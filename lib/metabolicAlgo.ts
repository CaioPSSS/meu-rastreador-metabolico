import { DailyLog, UserSettings } from '@prisma/client';
import { getWindowStartISODate, isValidCalendarISODate } from './dateUtils';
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
// Constantes Metabólicas Unificadas
//
// ENERGY_PER_KG_TISSUE = 7700 kcal/kg: usada de forma CONSISTENTE tanto na
// observação (TDEE empírico) quanto na prescrição (delta desejado), garantindo
// erro zero em regime permanente (R* = R).
//
// EXERCISE_EATBACK_FACTOR = 0.65: percentual das calorias de exercício somado
// ao orçamento diário visível. Como o motor subtrai esse mesmo eat-back médio
// ao estimar o TDEE Base (baseTDEE = totalTDEE - avgEatback), qualquer
// compensação metabólica (Pontzer) ou erro de wearable é absorvido sem dupla
// contagem.
// ---------------------------------------------------------------------------
export const EXERCISE_EATBACK_FACTOR = 0.65;
export const ENERGY_PER_KG_TISSUE = 7700;
export const EWMA_TAU_DAYS = 4.48; // 1 - exp(-1 / 4.48) ≈ 0.200 para pesagem diária
export const MAX_CYCLE_SHIFT_KCAL = 200;

export interface ExerciseCalorieInput {
  caloriesBurned?: number | null;
  grossCaloriesBurned?: number | null;
  netCaloriesBurned?: number | null;
  bmrDeductedCalories?: number | null;
}

export interface ExerciseCalorieSummary {
  grossCalories: number;
  netCalories: number | null;
  bmrDeducted: number | null;
  dietCredit: number;
  isNetCalibrated: boolean;
}

/**
 * Resume o gasto de exercício do dia sem inflação (1.30x) e sem dupla contagem de basal:
 * - Sync v2 (netCaloriesBurned presente): usa 100% do `netCaloriesBurned` como crédito líquido na dieta.
 * - Legado/manual (apenas caloriesBurned): aplica fallback conservador de 0.65x.
 */
export function getExerciseCalorieSummary(
  log?: ExerciseCalorieInput | null,
): ExerciseCalorieSummary {
  if (!log) {
    return {
      grossCalories: 0,
      netCalories: null,
      bmrDeducted: null,
      dietCredit: 0,
      isNetCalibrated: false,
    };
  }

  const rawGross =
    typeof log.grossCaloriesBurned === 'number' && Number.isFinite(log.grossCaloriesBurned)
      ? log.grossCaloriesBurned
      : typeof log.caloriesBurned === 'number' && Number.isFinite(log.caloriesBurned)
        ? log.caloriesBurned
        : 0;
  const grossCalories = rawGross > 0 ? Math.round(rawGross) : 0;

  const hasNet =
    typeof log.netCaloriesBurned === 'number' &&
    Number.isFinite(log.netCaloriesBurned) &&
    log.netCaloriesBurned >= 0;

  if (grossCalories <= 0) {
    return {
      grossCalories: 0,
      netCalories: hasNet ? 0 : null,
      bmrDeducted:
        typeof log.bmrDeductedCalories === 'number' && Number.isFinite(log.bmrDeductedCalories)
          ? Math.max(0, Math.round(log.bmrDeductedCalories))
          : hasNet
            ? 0
            : null,
      dietCredit: 0,
      isNetCalibrated: hasNet,
    };
  }

  if (hasNet) {
    const netCalories = Math.round(log.netCaloriesBurned as number);
    const bmrDeducted =
      typeof log.bmrDeductedCalories === 'number' &&
      Number.isFinite(log.bmrDeductedCalories) &&
      log.bmrDeductedCalories >= 0
        ? Math.round(log.bmrDeductedCalories)
        : Math.max(0, grossCalories - netCalories);

    return {
      grossCalories,
      netCalories,
      bmrDeducted,
      dietCredit: netCalories,
      isNetCalibrated: true,
    };
  }

  return {
    grossCalories,
    netCalories: null,
    bmrDeducted: null,
    dietCredit: Math.round(grossCalories * EXERCISE_EATBACK_FACTOR),
    isNetCalibrated: false,
  };
}

// ---------------------------------------------------------------------------
// 1. BMR, Corredor Seguro de Caloria Prescrita & Alvo Inicial
//    (Filosofia: ZERO travas artificiais na ingestão diária; clamping
//     personalizado por BMR/sexo apenas na caloria PRESCRITA.)
// ---------------------------------------------------------------------------
export function calculateBMR(params: {
  weightKg: number;
  heightCm: number;
  age: number;
  gender: string;
}): number {
  const { weightKg, heightCm, age, gender } = params;
  if (
    !Number.isFinite(weightKg) || weightKg <= 0 ||
    !Number.isFinite(heightCm) || heightCm <= 0 ||
    !Number.isFinite(age) || age <= 0
  ) {
    return 1600;
  }
  return 10 * weightKg + 6.25 * heightCm - 5 * age + (gender === 'M' ? 5 : -161);
}

export function getPrescribedTargetBounds(params: {
  age: number;
  height: number;
  gender: string;
  weightKg?: number | null;
}): { floor: number; ceiling: number; bmr: number | null } {
  const staticFloor = params.gender === 'M' ? 1500 : 1200;
  if (params.weightKg !== null && params.weightKg !== undefined && Number.isFinite(params.weightKg) && params.weightKg > 0) {
    const bmr = calculateBMR({
      weightKg: params.weightKg,
      heightCm: params.height,
      age: params.age,
      gender: params.gender,
    });
    const floor = Math.max(staticFloor, Math.round(bmr * 0.85));
    const ceiling = Math.min(6000, Math.max(3500, Math.round(bmr * 2.8)));
    return { floor, ceiling, bmr: Math.round(bmr) };
  }
  return { floor: staticFloor, ceiling: 5000, bmr: null };
}

export function clampPrescribedTarget(
  target: number,
  bounds: { floor: number; ceiling: number },
): number {
  if (!Number.isFinite(target)) return bounds.floor;
  return Math.max(bounds.floor, Math.min(bounds.ceiling, Math.round(target)));
}

/**
 * Garante coerência de sinal entre objetivo declarado (`goal`) e taxa semanal (`weeklyRate`).
 */
export function normalizeWeeklyRateForGoal(goal: string, weeklyRate: number): number {
  if (!Number.isFinite(weeklyRate)) return 0;
  if (goal === 'maintenance') return 0;
  if (goal === 'loss') return -Math.abs(weeklyRate);
  if (goal === 'gain') return Math.abs(weeklyRate);
  return weeklyRate;
}

export function calculateInitialTarget(data: SetupData): number {
  const bmr = calculateBMR({
    weightKg: data.weight,
    heightCm: data.height,
    age: data.age,
    gender: data.gender,
  });
  const tdee = bmr * data.activityLevel;
  const effectiveWeeklyRate = normalizeWeeklyRateForGoal(data.goal, data.weeklyRate);
  const dailyDeficitOrSurplus = (effectiveWeeklyRate * ENERGY_PER_KG_TISSUE) / 7;
  const raw = Math.round(tdee + dailyDeficitOrSurplus);
  const bounds = getPrescribedTargetBounds({
    age: data.age,
    height: data.height,
    gender: data.gender,
    weightKg: data.weight,
  });
  return clampPrescribedTarget(raw, bounds);
}

// ---------------------------------------------------------------------------
// 2. Utilitários & Deduplicação Segura
// ---------------------------------------------------------------------------
function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function parseIsoDateUtcMs(date: string): number | null {
  if (!isValidCalendarISODate(date)) return null;
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

function differenceInCalendarDays(msA: number, msB: number): number {
  return Math.round((msA - msB) / 86_400_000);
}

/**
 * Deduplica logs por data ISO válida e ordena cronologicamente (antigo → recente).
 */
export function deduplicateAndSortLogs(logs: DailyLog[]): DailyLog[] {
  const byDate = new Map<string, DailyLog>();
  for (const log of logs) {
    if (!log || typeof log.date !== 'string' || !isValidCalendarISODate(log.date)) continue;
    byDate.set(log.date, log);
  }
  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------
// 3. EWMA Temporal — Tendência de Peso com Decaimento Contínuo α(Δt)
//
// Substitui α fixo por observação por α(Δt) = 1 - exp(-Δt / τ), τ = 4.48d:
//   - Pesagem diária (Δt = 1d): α ≈ 0.200 (equivalente ao filtro anterior)
//   - Pesagem 2×/sem (Δt = 3.5d): α ≈ 0.542 (elimina atenuação de -58% na inclinação!)
// ---------------------------------------------------------------------------
export function calculateEWMATrend(logs: DailyLog[], tauDays = EWMA_TAU_DAYS): {
  trendKgPerDay: number;
  ewmaValues: Array<{ date: string; ewma: number }>;
} {
  const safeTau = Number.isFinite(tauDays) && tauDays > 0 ? tauDays : EWMA_TAU_DAYS;
  const deduped = deduplicateAndSortLogs(logs);

  const entries: Array<{ date: string; ms: number; weight: number }> = [];
  for (const log of deduped) {
    if (typeof log.weight !== 'number' || !Number.isFinite(log.weight) || log.weight <= 0) {
      continue;
    }
    const ms = parseIsoDateUtcMs(log.date);
    if (ms === null) continue;
    entries.push({ date: log.date, ms, weight: log.weight });
  }

  if (entries.length < 2) {
    return { trendKgPerDay: 0, ewmaValues: [] };
  }

  const ewmaValues: Array<{ date: string; ms: number; ewma: number }> = [];
  let ewma = entries[0].weight;
  ewmaValues.push({ date: entries[0].date, ms: entries[0].ms, ewma });

  for (let i = 1; i < entries.length; i++) {
    const dt = Math.max(1, differenceInCalendarDays(entries[i].ms, entries[i - 1].ms));
    const alpha = 1 - Math.exp(-dt / safeTau);
    ewma = alpha * entries[i].weight + (1 - alpha) * ewma;
    ewmaValues.push({ date: entries[i].date, ms: entries[i].ms, ewma });
  }

  const latestPoint = ewmaValues[ewmaValues.length - 1];
  const targetReferenceMs = latestPoint.ms - 7 * 86_400_000;

  let referencePoint = ewmaValues[0];
  let minDiff = Infinity;

  for (let i = 0; i < ewmaValues.length - 1; i++) {
    const point = ewmaValues[i];
    const diff = Math.abs(point.ms - targetReferenceMs);
    if (diff < minDiff) {
      minDiff = diff;
      referencePoint = point;
    }
  }

  const actualDays = differenceInCalendarDays(latestPoint.ms, referencePoint.ms);
  if (actualDays <= 0) {
    return {
      trendKgPerDay: 0,
      ewmaValues: ewmaValues.map(({ date, ewma: val }) => ({ date, ewma: val })),
    };
  }

  const trendKgPerDay = (latestPoint.ewma - referencePoint.ewma) / actualDays;
  return {
    trendKgPerDay: Number.isFinite(trendKgPerDay) ? trendKgPerDay : 0,
    ewmaValues: ewmaValues.map(({ date, ewma: val }) => ({ date, ewma: val })),
  };
}

// ---------------------------------------------------------------------------
// 4. Gate de Recálculo Semanal
//
// A meta só recalcula quando:
//   a) Passaram >= 7 dias desde o último recálculo (ou nunca foi recalculado)
//   b) Há pelo menos 4 pesagens válidas nos últimos 14 dias corridos (BRT)
// ---------------------------------------------------------------------------
export function shouldRecalculate(
  settings: UserSettings,
  recentLogs: DailyLog[],
  now: Date = new Date(),
): { allowed: boolean; reason: string } {
  if (settings.lastRecalcAt) {
    const daysSinceLastRecalc = Math.floor(
      (now.getTime() - new Date(settings.lastRecalcAt).getTime()) / 86_400_000,
    );
    if (daysSinceLastRecalc < 7) {
      return {
        allowed: false,
        reason: `Apenas ${daysSinceLastRecalc} dia(s) desde o último recálculo. Aguardando 7 dias completos.`,
      };
    }
  }

  const windowStart14 = getWindowStartISODate(14, now);
  const deduped = deduplicateAndSortLogs(recentLogs);
  const validWeights = deduped.filter(
    (log) =>
      log.date >= windowStart14 &&
      typeof log.weight === 'number' &&
      Number.isFinite(log.weight) &&
      log.weight > 0,
  );

  if (validWeights.length < 4) {
    return {
      allowed: false,
      reason: `Apenas ${validWeights.length} pesagem(ns) nos últimos 14 dias. Mínimo necessário: 4.`,
    };
  }

  return { allowed: true, reason: 'weekly_cycle' };
}

// ---------------------------------------------------------------------------
// 5. Motor Adaptativo Unificado (Sem Dupla Contagem, Sem Viés 6200/7700,
//    Sem Viés MNAR, Com Deadband Correto no Erro de Taxa Semanal)
// ---------------------------------------------------------------------------
export function recalculateAdaptiveTarget(
  logs: DailyLog[],
  settings: UserSettings[],
  now: Date = new Date(),
): number {
  if (settings.length === 0) {
    return 2000;
  }

  const config = settings[0];
  const currentTarget = Number.isFinite(config.currentCalorieTarget)
    ? Math.round(config.currentCalorieTarget)
    : 2000;

  const deduped = deduplicateAndSortLogs(logs);
  if (deduped.length < 4) {
    return currentTarget;
  }

  const windowStart14 = getWindowStartISODate(14, now);
  const windowStart21 = getWindowStartISODate(21, now);
  const last14Days = deduped.filter((l) => l.date >= windowStart14);
  const last21Days = deduped.filter((l) => l.date >= windowStart21);

  const validCalorieLogs = last14Days.filter((l) => {
    if (typeof l.caloriesConsumed !== 'number' || !Number.isFinite(l.caloriesConsumed) || l.caloriesConsumed < 0) {
      return false;
    }
    return getLoggingModeWeight(l.loggingMode, true) > 0;
  });

  const effectiveCalorieDays = validCalorieLogs.reduce(
    (sum, l) =>
      sum +
      getLoggingModeWeight(l.loggingMode, true, {
        totalCalories: l.caloriesConsumed,
        retrospectiveCalories: l.retrospectiveCalories,
        hasRecallText: Boolean(l.recallText),
      }),
    0,
  );
  const exactDaysCount = validCalorieLogs.filter(
    (l) => normalizeLoggingMode(l.loggingMode) === 'tracked',
  ).length;

  const validWeightEntries = last21Days.filter(
    (l) => typeof l.weight === 'number' && Number.isFinite(l.weight) && l.weight > 0,
  );

  // Exige mínimo de 4 pesagens, >= 7 dias efetivos ponderados e >= 4 dias exatos
  if (validWeightEntries.length < 4 || effectiveCalorieDays < 7 || exactDaysCount < 4) {
    return currentTarget;
  }

  // Tendência EWMA temporal (α(Δt))
  const { trendKgPerDay } = calculateEWMATrend(last21Days);

  // Média uniforme 1/N na ingestão (elimina viés MNAR!)
  const avgCaloriesIn = average(validCalorieLogs.map((l) => l.caloriesConsumed as number));

  // TDEE Total empírico e TDEE Base empírico (subtraindo o crédito líquido de treino — zero dupla contagem!)
  const totalEmpiricalTDEE = avgCaloriesIn - trendKgPerDay * ENERGY_PER_KG_TISSUE;
  const avgExerciseEatback = average(
    validCalorieLogs.map((l) => getExerciseCalorieSummary(l).dietCredit),
  );
  const baseEmpiricalTDEE = totalEmpiricalTDEE - avgExerciseEatback;

  const effectiveWeeklyRate = normalizeWeeklyRateForGoal(config.goal, config.weeklyRate);
  const targetedChangeDelta = (effectiveWeeklyRate * ENERGY_PER_KG_TISSUE) / 7;
  const rawBaseTarget = baseEmpiricalTDEE + targetedChangeDelta;

  if (!Number.isFinite(rawBaseTarget)) {
    return currentTarget;
  }

  // Corredor seguro de caloria PRESCRITA baseado no BMR/sexo
  const latestWeight = validWeightEntries[validWeightEntries.length - 1].weight as number;
  const bounds = getPrescribedTargetBounds({
    age: config.age,
    height: config.height,
    gender: config.gender,
    weightKg: latestWeight,
  });

  const isCurrentOutOfBounds = currentTarget < bounds.floor || currentTarget > bounds.ceiling;

  // Zona de estabilidade correta: deadband sobre o ERRO da taxa semanal de peso
  // (se a tendência real já está a ±100 g/semana da taxa desejada e a meta atual está
  // dentro do corredor seguro, mantém a meta estável).
  const weeklyRateErrorKg = Math.abs(trendKgPerDay * 7 - effectiveWeeklyRate);
  if (!isCurrentOutOfBounds && weeklyRateErrorKg < 0.1) {
    return currentTarget;
  }

  // Suavização conservadora (ganho 0.50 amortecido pela fração de confiabilidade dos dados)
  const reliabilityRatio = clamp(effectiveCalorieDays / Math.max(1, validCalorieLogs.length), 0.4, 1.0);
  const gain = 0.5 * reliabilityRatio;

  const clampedRaw = clampPrescribedTarget(rawBaseTarget, bounds);
  const smoothedTarget = Math.round(currentTarget + gain * (clampedRaw - currentTarget));

  // Passo máximo por ciclo: ±200 kcal (sem salto brusco nem deadlock se partir fora do corredor)
  const stepTarget = clamp(
    smoothedTarget,
    currentTarget - MAX_CYCLE_SHIFT_KCAL,
    currentTarget + MAX_CYCLE_SHIFT_KCAL,
  );

  // Se o alvo atual já está dentro dos limites, garante permanência em [floor, ceiling].
  // Se estava fora (ex.: dado legado < floor), converge em passos <= 200 kcal na direção do corredor.
  const finalTarget = isCurrentOutOfBounds
    ? stepTarget
    : clampPrescribedTarget(stepTarget, bounds);

  if (!isCurrentOutOfBounds && Math.abs(finalTarget - currentTarget) < 25) {
    return currentTarget;
  }

  return Number.isFinite(finalTarget) ? finalTarget : currentTarget;
}

// ---------------------------------------------------------------------------
// 6. Geração de Insights Semanais (com guarda de divisão por zero e PT-BR)
// ---------------------------------------------------------------------------
function modeMood(logs: DailyLog[]) {
  const moodMap: Record<string, number> = {};
  logs.forEach((log) => {
    if (log.mood) moodMap[log.mood] = (moodMap[log.mood] || 0) + 1;
  });
  const sorted = Object.entries(moodMap).sort((a, b) => b[1] - a[1]);
  return sorted[0]?.[0] || 'Regular';
}

export function generateInsights(logs: DailyLog[], settings: UserSettings[]): string[] {
  if (!logs.length || settings.length === 0) {
    return ['Cadastre seus primeiros registros para receber recomendações automáticas.'];
  }

  const currentTarget = settings[0].currentCalorieTarget;
  const windowStart7 = getWindowStartISODate(7);
  const recent = deduplicateAndSortLogs(logs).filter((l) => l.date >= windowStart7);
  const sample = recent.length > 0 ? recent : deduplicateAndSortLogs(logs).slice(-7);

  const weekCalLogs = sample.filter(
    (l) =>
      typeof l.caloriesConsumed === 'number' &&
      Number.isFinite(l.caloriesConsumed) &&
      l.caloriesConsumed >= 0 &&
      getLoggingModeWeight(l.loggingMode, true) > 0,
  );
  const weekSleep = sample
    .map((l) => l.sleepHours)
    .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 0);
  const weekWater = sample
    .map((l) => l.waterIntake)
    .filter((w): w is number => typeof w === 'number' && Number.isFinite(w) && w >= 0);
  const weekStress = sample
    .map((l) => l.stressLevel)
    .filter((s): s is number => typeof s === 'number' && Number.isFinite(s) && s >= 1);
  const weekProtein = sample
    .filter(
      (l) =>
        typeof l.proteinConsumed === 'number' &&
        Number.isFinite(l.proteinConsumed) &&
        l.proteinConsumed >= 0 &&
        getLoggingModeWeight(l.loggingMode, true) > 0,
    )
    .map((l) => l.proteinConsumed as number);
  const weekWeights = sample
    .map((l) => l.weight)
    .filter((w): w is number => typeof w === 'number' && Number.isFinite(w) && w > 0);

  const estimatedDaysThisWeek = sample.filter(
    (l) => l.caloriesConsumed !== null && isEstimatedLoggingMode(l.loggingMode),
  ).length;
  const heavyOffDietDays = sample.filter((l) => isHeavyOffDietTier(l.adherenceTier)).length;

  const insights: string[] = [];

  // Considerar o crédito líquido médio de exercício da semana nos dias com calorias
  if (weekCalLogs.length >= 4) {
    const avgCalories = average(weekCalLogs.map((l) => l.caloriesConsumed as number));
    const avgExerciseBonus = average(
      weekCalLogs.map((l) => getExerciseCalorieSummary(l).dietCredit),
    );
    const effectiveTarget = currentTarget + avgExerciseBonus;

    if (avgCalories > effectiveTarget + 150) {
      insights.push('A média de ingestão está acima da meta ajustada com exercício. Ajuste refeições para reduzir o excesso calórico.');
    } else if (avgCalories < effectiveTarget - 150) {
      insights.push('A ingestão média está abaixo da meta ajustada com exercício. Atenção para não reduzir demais se houver desconforto.');
    } else {
      insights.push('A ingestão calórica média está alinhada com a meta atual.');
    }
  }

  if (estimatedDaysThisWeek >= 4) {
    insights.push(
      `Você teve ${estimatedDaysThisWeek} dias estimados/retrospectivos na última semana. O motor protegeu sua meta contra distorções enquanto você retoma a pesagem.`,
    );
  } else if (heavyOffDietDays >= 2) {
    insights.push(
      `Foram registrados ${heavyOffDietDays} dias de fuga mais intensa na semana. Foque na consistência dos próximos dias antes de avaliar ajustes na meta.`,
    );
  }

  if (weekProtein.length >= 3 && weekWeights.length >= 2) {
    const avgProtein = average(weekProtein);
    const avgWeight = average(weekWeights);
    if (avgWeight > 0 && Number.isFinite(avgProtein / avgWeight)) {
      const proteinPerKg = avgProtein / avgWeight;
      if (proteinPerKg < 1.6) {
        insights.push('Sua ingestão de proteína está abaixo de 1.6g/kg. Risco maior de perda de massa magra em dietas com treino intenso.');
      } else {
        insights.push('A ingestão proteica está adequada para preservar massa magra.');
      }
    }
  }

  if (weekSleep.length >= 3) {
    const avgSleep = average(weekSleep);
    if (avgSleep < 7) {
      insights.push('O sono está abaixo de 7 horas na última semana. Sono ruim pode afetar o metabolismo e a recuperação.');
    } else {
      insights.push('O sono está satisfatório. Boa recuperação ajuda na adaptação metabólica.');
    }
  }

  if (weekWater.length >= 3) {
    const avgWater = average(weekWater);
    if (avgWater < 2000) {
      insights.push('A hidratação média está baixa. Beba mais água para apoiar o metabolismo e a recuperação.');
    } else {
      insights.push('A hidratação está boa. Continuar assim ajuda nos processos metabólicos.');
    }
  }

  if (weekStress.length >= 3) {
    const avgStress = average(weekStress);
    if (avgStress >= 4) {
      insights.push('O estresse está alto. Considere estratégias de relaxamento para melhorar o controle metabólico.');
    } else {
      insights.push('O nível de estresse está sob controle. Isso favorece a qualidade do progresso.');
    }
  }

  const mood = modeMood(sample);
  insights.push(`Humor predominante da semana: ${mood}.`);

  return insights;
}
