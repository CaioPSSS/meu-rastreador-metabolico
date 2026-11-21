import { DailyLog, UserSettings } from '@prisma/client';
import { getDaysAgoLocalISODate } from './dateUtils';
import {
  getLoggingModeWeight,
  isEstimatedLoggingMode,
  isHeavyOffDietTier,
  normalizeLoggingMode,
} from './retrospectiveConfig';

type SetupData = {
  age: number;
  height: number;
  weight: number;
  gender: string;
  activityLevel: number;
  goal: string;
  weeklyRate: number;
};

// ---------------------------------------------------------------------------
// Fator de Eat-Back de Exercício
//
// Define qual percentual das calorias de exercício é adicionado ao orçamento
// diário de consumo. 65% é um valor equilibrado para dados estruturados
// (Strava, cálculos baseados em séries/RPE/peso/tempo), que são mais precisos
// que wearables genéricos (erro médio 25-40%), mas ainda possuem margem de
// incerteza na conversão metabólica individual.
// ---------------------------------------------------------------------------
export const EXERCISE_EATBACK_FACTOR = 0.65;

// ---------------------------------------------------------------------------
// 1. Cálculo Inicial Baseado em Fórmulas Clínicas (Mifflin-St Jeor)
// ---------------------------------------------------------------------------
export function calculateInitialTarget(data: SetupData): number {
  const bmr = 10 * data.weight + 6.25 * data.height - 5 * data.age + (data.gender === 'M' ? 5 : -161);
  const tdee = bmr * data.activityLevel;
  const dailyDeficitOrSurplus = (data.weeklyRate * 7700) / 7;
  return Math.round(tdee + dailyDeficitOrSurplus);
}

// ---------------------------------------------------------------------------
// 2. Utilitários
// ---------------------------------------------------------------------------
function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function weightedAverage(entries: Array<{ value: number; weight: number }>): number {
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
  if (totalWeight <= 0) return 0;
  return entries.reduce((sum, e) => sum + e.value * e.weight, 0) / totalWeight;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function parseIsoDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

function differenceInDays(dateA: Date, dateB: Date): number {
  return Math.floor((dateA.getTime() - dateB.getTime()) / 86_400_000);
}

// ---------------------------------------------------------------------------
// 3. EWMA — Tendência de Peso via Média Móvel Exponencialmente Ponderada
//
// Substitui a regressão linear simples (OLS), que era sensível a outliers
// de retenção hídrica. A EWMA pondera os dias mais recentes com mais peso,
// filtrando o ruído de curto prazo de forma progressiva.
//
// alpha = 0.2: janela efetiva de ~9 dias (equilíbrio entre resposta e estabilidade)
// ---------------------------------------------------------------------------
export function calculateEWMATrend(logs: DailyLog[], alpha = 0.2): {
  trendKgPerDay: number;
  ewmaValues: Array<{ date: string; ewma: number }>;
} {
  const entries = logs
    .filter((log) => log.weight !== null)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((log) => ({ date: log.date, weight: log.weight as number }));

  if (entries.length < 2) {
    return { trendKgPerDay: 0, ewmaValues: [] };
  }

  // Calcular série EWMA
  const ewmaValues: Array<{ date: string; ewma: number }> = [];
  let ewma = entries[0].weight;
  ewmaValues.push({ date: entries[0].date, ewma });

  for (let i = 1; i < entries.length; i++) {
    ewma = alpha * entries[i].weight + (1 - alpha) * ewma;
    ewmaValues.push({ date: entries[i].date, ewma });
  }

  // Tendência = diferença entre EWMA mais recente e EWMA de ~7 dias atrás,
  // dividida pelo intervalo real de dias entre os dois pontos.
  const latestPoint = ewmaValues[ewmaValues.length - 1];
  const latestEwma = latestPoint.ewma;
  const latestDate = parseIsoDate(latestPoint.date);
  const targetReferenceDate = new Date(latestDate.getTime() - 7 * 86_400_000);

  let referenceEwma = ewmaValues[0].ewma;
  let referenceDateActual = parseIsoDate(ewmaValues[0].date);
  let minDiff = Infinity;

  for (let i = 0; i < ewmaValues.length - 1; i++) {
    const point = ewmaValues[i];
    const pointDate = parseIsoDate(point.date);
    const diff = Math.abs(differenceInDays(pointDate, targetReferenceDate));
    if (diff < minDiff) {
      minDiff = diff;
      referenceEwma = point.ewma;
      referenceDateActual = pointDate;
    }
  }

  const actualDays = Math.max(1, Math.abs(differenceInDays(latestDate, referenceDateActual)));
  const trendKgPerDay = (latestEwma - referenceEwma) / actualDays;

  return { trendKgPerDay, ewmaValues };
}

// ---------------------------------------------------------------------------
// 4. Gate de Recálculo Semanal
//
// A meta só recalcula quando:
//   a) Passaram >= 7 dias desde o último recálculo (ou nunca foi recalculado)
//   b) Há pelo menos 4 pesagens válidas nos últimos 14 dias
//
// Isso elimina a oscilação diária causada por flutuações de retenção hídrica.
// ---------------------------------------------------------------------------
export function shouldRecalculate(
  settings: UserSettings,
  recentLogs: DailyLog[],
): { allowed: boolean; reason: string } {
  const now = new Date();

  if (settings.lastRecalcAt) {
    const daysSinceLastRecalc = differenceInDays(now, new Date(settings.lastRecalcAt));
    if (daysSinceLastRecalc < 7) {
      return {
        allowed: false,
        reason: `Apenas ${daysSinceLastRecalc} dia(s) desde o ultimo recalculo. Aguardando 7 dias completos.`,
      };
    }
  }

  const fourteenDaysAgoIso = getDaysAgoLocalISODate(14, now);
  const validWeights = recentLogs.filter((log) => {
    if (log.weight === null || log.weight === undefined) return false;
    return log.date >= fourteenDaysAgoIso;
  });

  if (validWeights.length < 4) {
    return {
      allowed: false,
      reason: `Apenas ${validWeights.length} pesagem(ns) nos ultimos 14 dias. Minimo necessario: 4.`,
    };
  }

  return { allowed: true, reason: 'weekly_cycle' };
}

// ---------------------------------------------------------------------------
// 5. Motor Adaptativo
//
// Melhorias:
//   - EWMA ao inves de regressao OLS (mais estavel contra outliers)
//   - Media ponderada por confiabilidade do registro (pesado vs retrospectivo)
//   - Trava de minimo de dias exatos para proteger TDEE em periodos longos fora
//   - caloriesBurned incorporado como contexto direcional (fator 0.15)
//   - Constante de energia mista 6200 kcal/kg (mais realista que 7700 puro)
//   - Zona de estabilidade com criterio OR considerando eat-back de exercicio
//   - Suavizacao 50/50 (era 45/55) — mais conservador por ciclo
// ---------------------------------------------------------------------------
export function recalculateAdaptiveTarget(logs: DailyLog[], settings: UserSettings[]): number {
  if (logs.length < 14 || settings.length === 0) {
    return settings[0]?.currentCalorieTarget || 2000;
  }

  const config = settings[0];
  const sortedLogs = [...logs].sort((a, b) => a.date.localeCompare(b.date));
  const last14Days = sortedLogs.slice(-14);
  const last21Days = sortedLogs.slice(-21);

  const weightedCalories = last14Days
    .filter((l) => l.caloriesConsumed !== null && getLoggingModeWeight(l.loggingMode, true) > 0)
    .map((l) => ({
      value: l.caloriesConsumed as number,
      weight: getLoggingModeWeight(l.loggingMode, true),
      isExact: normalizeLoggingMode(l.loggingMode) === 'tracked',
    }));

  const effectiveCalorieDays = weightedCalories.reduce((sum, entry) => sum + entry.weight, 0);
  const exactDaysCount = weightedCalories.filter((entry) => entry.isExact).length;

  const validWeightEntries = last21Days.filter((l) => l.weight !== null);

  // Exige mínimo de dias efetivos ponderados (>= 7) e mínimo de dias exatos (>= 4)
  // para evitar distorção de meta após períodos longos sem pesagem.
  if (validWeightEntries.length < 4 || effectiveCalorieDays < 7 || exactDaysCount < 4) {
    return config.currentCalorieTarget;
  }

  // EWMA para tendencia de peso (mais robusta que OLS)
  const { trendKgPerDay } = calculateEWMATrend(last21Days);
  const avgCaloriesIn = weightedAverage(weightedCalories);

  // Constante de tecido misto: 6200 kcal/kg
  // Mais realista para mudancas de peso corporal observadas (gordura + glicogenio + agua)
  const ENERGY_PER_KG_MIXED = 6200;
  const realDailyEnergyDelta = trendKgPerDay * ENERGY_PER_KG_MIXED;

  // caloriesBurned como contexto direcional com fator conservador 0.15 diluído na janela de 14d
  const totalExerciseCalories = last14Days.reduce((sum, l) => {
    if (l.caloriesBurned && l.caloriesBurned > 0 && l.trainingType !== 'Descanso') {
      return sum + l.caloriesBurned;
    }
    return sum;
  }, 0);
  const avgExerciseBoost = (totalExerciseCalories / Math.max(1, last14Days.length)) * 0.15;

  const empiricalTDEE = avgCaloriesIn - realDailyEnergyDelta + avgExerciseBoost;

  const targetedChangeDelta = (config.weeklyRate * 7700) / 7;
  const rawTarget = empiricalTDEE + targetedChangeDelta;

  // Suavizacao 50/50: mais conservador que o anterior 45/55
  const smoothedTarget = Math.round(config.currentCalorieTarget * 0.5 + rawTarget * 0.5);

  // Limite de variacao por ciclo: 200 kcal
  const maxShift = 200;
  const adjustedTarget = clamp(
    smoothedTarget,
    config.currentCalorieTarget - maxShift,
    config.currentCalorieTarget + maxShift,
  );

  // Zona de estabilidade: criterio OR considerando o eat-back médio de exercício
  const weeklyTrendGrams = Math.abs(trendKgPerDay * 7 * 1000);
  const avgExerciseEatback = average(
    last14Days.map((l) => Math.round((l.caloriesBurned || 0) * EXERCISE_EATBACK_FACTOR))
  );
  const effectiveTarget = config.currentCalorieTarget + avgExerciseEatback;
  const calorieCompliance = Math.abs(avgCaloriesIn - effectiveTarget);

  if (weeklyTrendGrams < 100 || calorieCompliance < 80) {
    return config.currentCalorieTarget;
  }

  return clamp(adjustedTarget, 1200, 5000);
}

// ---------------------------------------------------------------------------
// 6. Geracao de Insights Semanais
// ---------------------------------------------------------------------------
function medianMood(logs: DailyLog[]) {
  const moodMap: Record<string, number> = {};
  logs.forEach((log) => {
    if (log.mood) moodMap[log.mood] = (moodMap[log.mood] || 0) + 1;
  });
  const sorted = Object.entries(moodMap).sort((a, b) => b[1] - a[1]);
  return sorted[0]?.[0] || 'Regular';
}

export function generateInsights(logs: DailyLog[], settings: UserSettings[]): string[] {
  if (!logs.length || settings.length === 0) {
    return ['Cadastre seus primeiros registros para receber recomendacoes automaticas.'];
  }

  const currentTarget = settings[0].currentCalorieTarget;
  const recent = [...logs].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 7);

  const weekWeightedCalories = recent
    .filter((l) => l.caloriesConsumed !== null && getLoggingModeWeight(l.loggingMode, true) > 0)
    .map((l) => ({
      value: l.caloriesConsumed as number,
      weight: getLoggingModeWeight(l.loggingMode, true),
    }));
  const weekSleep = recent.map((l) => l.sleepHours).filter((s): s is number => s !== null);
  const weekWater = recent.map((l) => l.waterIntake).filter((w): w is number => w !== null);
  const weekStress = recent.map((l) => l.stressLevel).filter((s): s is number => s !== null);
  const weekWeightedProtein = recent
    .filter((l) => l.proteinConsumed !== null && getLoggingModeWeight(l.loggingMode, true) > 0)
    .map((l) => ({
      value: l.proteinConsumed as number,
      weight: getLoggingModeWeight(l.loggingMode, true),
    }));
  const weekWeights = recent.map((l) => l.weight).filter((w): w is number => w !== null);
  const estimatedDaysThisWeek = recent.filter(
    (l) => l.caloriesConsumed !== null && isEstimatedLoggingMode(l.loggingMode)
  ).length;
  const heavyOffDietDays = recent.filter((l) => isHeavyOffDietTier(l.adherenceTier)).length;

  const insights: string[] = [];

  // Considerar o bônus médio de exercício da semana (65% eat-back)
  const weekExerciseBonuses = recent.map((l) => Math.round((l.caloriesBurned || 0) * EXERCISE_EATBACK_FACTOR));
  const avgExerciseBonus = weekExerciseBonuses.length > 0 ? average(weekExerciseBonuses) : 0;
  const effectiveTarget = currentTarget + avgExerciseBonus;

  if (weekWeightedCalories.length >= 4) {
    const avgCalories = weightedAverage(weekWeightedCalories);
    if (avgCalories > effectiveTarget + 150) {
      insights.push('A media ponderada de ingestao esta acima da meta ajustada com exercicio. Ajuste refeicoes para reduzir o excesso calorico.');
    } else if (avgCalories < effectiveTarget - 150) {
      insights.push('A ingestao media ponderada esta abaixo da meta ajustada com exercicio. Atencao para nao reduzir demais se houver desconforto.');
    } else {
      insights.push('A ingestao calorica media esta alinhada com a meta atual.');
    }
  }

  if (estimatedDaysThisWeek >= 4) {
    insights.push(
      `Voce teve ${estimatedDaysThisWeek} dias estimados/retrospectivos na ultima semana. O motor protegeu sua meta contra distorcoes enquanto voce retoma a pesagem.`
    );
  } else if (heavyOffDietDays >= 2) {
    insights.push(
      `Foram registrados ${heavyOffDietDays} dias de fuga mais intensa na semana. Foque na consistencia dos proximos dias antes de avaliar ajustes na meta.`
    );
  }

  if (weekWeightedProtein.length >= 3 && weekWeights.length >= 2) {
    const avgProtein = weightedAverage(weekWeightedProtein);
    const avgWeight = average(weekWeights);
    const proteinPerKg = avgProtein / avgWeight;
    if (proteinPerKg < 1.6) {
      insights.push('Sua ingestao de proteina esta abaixo de 1.6g/kg. Risco maior de perda de massa magra em dietas com treino intenso.');
    } else {
      insights.push('A ingestao proteica esta adequada para preservar massa magra.');
    }
  }

  if (weekSleep.length >= 3) {
    const avgSleep = average(weekSleep);
    if (avgSleep < 7) {
      insights.push('O sono esta abaixo de 7 horas na ultima semana. Sono ruim pode afetar o metabolismo.');
    } else {
      insights.push('O sono esta satisfatorio. Boa recuperacao ajuda na adaptacao metabolica.');
    }
  }

  if (weekWater.length >= 3) {
    const avgWater = average(weekWater);
    if (avgWater < 2000) {
      insights.push('A hidratacao media esta baixa. Beba mais agua para apoiar o metabolismo e a recuperacao.');
    } else {
      insights.push('A hidratacao esta boa. Continuar assim ajuda nos processos metabolicos.');
    }
  }

  if (weekStress.length >= 3) {
    const avgStress = average(weekStress);
    if (avgStress >= 4) {
      insights.push('O estresse esta alto. Considere estrategias de relaxamento para melhorar o controle metabolico.');
    } else {
      insights.push('O nivel de estresse esta sob controle. Isso favorece a qualidade do progresso.');
    }
  }

  const mood = medianMood(recent);
  insights.push(`Humor predominante da semana: ${mood}.`);

  return insights;
}
