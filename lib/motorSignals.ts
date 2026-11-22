import { DailyLog, UserSettings } from '@prisma/client';
import {
  ENERGY_PER_KG_TISSUE,
  EXERCISE_EATBACK_FACTOR,
  calculateEWMATrend,
  deduplicateAndSortLogs,
  recalculateAdaptiveTarget,
} from './metabolicAlgo';
import { getLocalISODate, getWindowStartISODate } from './dateUtils';
import {
  AdherenceTier,
  LoggingMode,
  getLoggingModeWeight,
  isEstimatedLoggingMode,
  isOffDietTier,
  normalizeAdherenceTier,
  normalizeLoggingMode,
} from './retrospectiveConfig';

// ---------------------------------------------------------------------------
// Tipos exportados — usados pelo cron, pelo endpoint manual e pelo dashboard
// ---------------------------------------------------------------------------

export type ConfidenceLevel = 'high' | 'medium' | 'low';

export interface MotorSignals {
  tdeeEmpirical: number | null;       // TDEE BASE empírico (compatível com meta base + 65% eat-back)
  tdeeTotalEmpirical: number | null;  // TDEE TOTAL empírico (incluindo gasto de exercício)
  recommendedBaseTarget: number | null; // Proposta determinística do núcleo metabólico unificado
  weightTrendKgPerWeek: number | null;
  avgCaloriesIn: number | null;       // Média 1/N sem viés MNAR
  intakeUncertaintyKcal: number | null; // Incerteza propagada σ_I da média (kcal/dia)
  calorieCompliance: number;          // % de dias com consumo dentro de ±150 kcal da meta ajustada com exercício
  avgProteinPerKg: number | null;
  weightEntriesCount: number;
  calorieEntriesCount: number;
  effectiveCalorieDays: number;       // Soma ponderada dos pesos de confiabilidade (1.0 / 0.75 / 0.65 / 0.40)
  exactDaysCount: number;             // Dias 100% pesados (loggingMode === 'tracked') com calorias
  estimatedDaysCount: number;         // Dias parciais completados + recordatório IA + escala rápida
  loggingModeCounts: Record<LoggingMode, number>;
  adherenceBreakdown: Partial<Record<AdherenceTier, number>>;
  avgExerciseBurn: number | null;     // Média de kcal gastas em dias de treino
  avgExerciseEatback: number | null;  // Bônus médio de eat-back (65%) nos dias com registro calórico
  trainingDaysCount: number;          // Quantidade de dias de treino nos últimos 14 dias
  confidence: ConfidenceLevel;        // Determinístico — baseado em qualidade e ponderação dos dados
}

export interface WeekSummary {
  weekOf: string;                            // Data inicial da janela (ISO)
  avgCalories: number | null;
  avgProteinG: number | null;
  avgProteinPerKg: number | null;
  avgSleepHours: number | null;
  avgWaterMl: number | null;
  avgStressLevel: number | null;
  weightTrendKgPerWeek: number | null;
  calorieCompliance: number | null;          // % days on target
  exactDaysCount: number;
  estimatedDaysCount: number;
  effectiveCalorieDays: number;
  adherenceBreakdown: Partial<Record<AdherenceTier, number>>;
  trainingDays: Record<string, number>;      // { 'Musculação': 3, 'Descanso': 2, ... }
}

// ---------------------------------------------------------------------------
// Utilitários internos
// ---------------------------------------------------------------------------

function safeAvg(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/**
 * Estima o desvio-padrão (σ_d) diário em kcal para propagação de incerteza
 * da média de ingestão σ_I = (1/N) * sqrt(sum(σ_d^2)).
 */
function estimateDayIntakeSigma(log: DailyLog): number {
  const cal = log.caloriesConsumed ?? 0;
  if (
    typeof log.retrospectiveCaloriesMin === 'number' &&
    typeof log.retrospectiveCaloriesMax === 'number' &&
    Number.isFinite(log.retrospectiveCaloriesMin) &&
    Number.isFinite(log.retrospectiveCaloriesMax) &&
    log.retrospectiveCaloriesMax >= log.retrospectiveCaloriesMin
  ) {
    // Aproximação: faixa [min, max] ≈ ±1.5σ → σ ≈ (max - min) / 3
    return (log.retrospectiveCaloriesMax - log.retrospectiveCaloriesMin) / 3;
  }

  const mode = normalizeLoggingMode(log.loggingMode);
  switch (mode) {
    case 'tracked':
      return cal * 0.04; // ~4% de incerteza intrínseca de tabela nutricional/pesagem
    case 'partial_completed':
      return cal * 0.1;
    case 'retrospective_recall':
      return cal * 0.14;
    case 'retrospective_scale':
      return cal * 0.2;
    default:
      return 0;
  }
}

// ---------------------------------------------------------------------------
// computeMotorSignals
//
// Calcula os sinais determinísticos que alimentam a IA Árbitro (Portão Único).
//
// Melhorias da Onda 1:
//   - Janela inclusiva exata de 14 dias corridos em America/Sao_Paulo (hoje-13..hoje)
//   - Média uniforme 1/N na ingestão (elimina viés MNAR!) + propagação de σ_I
//   - TDEE Base empírico subtrai avgExerciseEatback (elimina dupla contagem +0,80·E)
//   - Densidade unificada 7700 kcal/kg (elimina viés 6200/7700)
//   - EWMA temporal α(Δt) (elimina atenuação em pesagens esparsas)
//   - Guardas rigorosos contra NaN, pesos <= 0 e duplicatas
// ---------------------------------------------------------------------------
export function computeMotorSignals(
  logs: DailyLog[],
  settings: UserSettings,
  now: Date = new Date(),
): MotorSignals {
  const windowStart14 = getWindowStartISODate(14, now);
  const windowStart21 = getWindowStartISODate(21, now);

  const sorted = deduplicateAndSortLogs(logs);
  const last14 = sorted.filter((l) => l.date >= windowStart14);
  const last21 = sorted.filter((l) => l.date >= windowStart21);

  const recentWeights = last14.filter(
    (l) => typeof l.weight === 'number' && Number.isFinite(l.weight) && l.weight > 0,
  );
  const recentCalLogs = last14.filter((l) => {
    if (typeof l.caloriesConsumed !== 'number' || !Number.isFinite(l.caloriesConsumed) || l.caloriesConsumed < 0) {
      return false;
    }
    return getLoggingModeWeight(l.loggingMode, true) > 0;
  });

  const loggingModeCounts: Record<LoggingMode, number> = {
    tracked: 0,
    vision_estimated: 0,
    partial_completed: 0,
    retrospective_recall: 0,
    retrospective_scale: 0,
    untracked: 0,
  };

  const adherenceBreakdown: Partial<Record<AdherenceTier, number>> = {};

  let effectiveCalorieDaysRaw = 0;
  let exactDaysCount = 0;
  let estimatedDaysCount = 0;

  for (const log of last14) {
    const mode = normalizeLoggingMode(log.loggingMode);
    const hasCal =
      typeof log.caloriesConsumed === 'number' &&
      Number.isFinite(log.caloriesConsumed) &&
      log.caloriesConsumed >= 0;

    if (hasCal && getLoggingModeWeight(mode, true) > 0) {
      loggingModeCounts[mode] += 1;
      const w = getLoggingModeWeight(mode, true, {
        totalCalories: log.caloriesConsumed,
        retrospectiveCalories: log.retrospectiveCalories,
        hasRecallText: Boolean(log.recallText),
      });
      effectiveCalorieDaysRaw += w;
      if (mode === 'tracked') {
        exactDaysCount += 1;
      } else if (isEstimatedLoggingMode(mode)) {
        estimatedDaysCount += 1;
      }
    } else {
      loggingModeCounts.untracked += 1;
    }

    const tier = normalizeAdherenceTier(log.adherenceTier);
    if (tier) {
      adherenceBreakdown[tier] = (adherenceBreakdown[tier] ?? 0) + 1;
    }
  }

  const effectiveCalorieDays = parseFloat(effectiveCalorieDaysRaw.toFixed(2));
  const weightEntriesCount = recentWeights.length;
  const calorieEntriesCount = recentCalLogs.length;

  // Confidence determinística com trava de mínimo de dias exatos
  let confidence: ConfidenceLevel = 'low';
  if (effectiveCalorieDays >= 10 && exactDaysCount >= 7 && weightEntriesCount >= 6) {
    confidence = 'high';
  } else if (effectiveCalorieDays >= 7 && exactDaysCount >= 4 && weightEntriesCount >= 4) {
    confidence = 'medium';
  }

  if (confidence === 'low') {
    return {
      tdeeEmpirical: null,
      tdeeTotalEmpirical: null,
      recommendedBaseTarget: null,
      weightTrendKgPerWeek: null,
      avgCaloriesIn: null,
      intakeUncertaintyKcal: null,
      calorieCompliance: 0,
      avgProteinPerKg: null,
      weightEntriesCount,
      calorieEntriesCount,
      effectiveCalorieDays,
      exactDaysCount,
      estimatedDaysCount,
      loggingModeCounts,
      adherenceBreakdown,
      avgExerciseBurn: null,
      avgExerciseEatback: null,
      trainingDaysCount: 0,
      confidence,
    };
  }

  // Tendência de peso via EWMA temporal (janela de 21 dias corridos)
  const { trendKgPerDay } = calculateEWMATrend(last21);
  const weightTrendKgPerWeek = parseFloat((trendKgPerDay * 7).toFixed(3));

  // Média uniforme 1/N de calorias consumidas (zero viés MNAR)
  const calValues = recentCalLogs.map((l) => l.caloriesConsumed as number);
  const avgCaloriesIn = safeAvg(calValues);

  // Incerteza propagada da média σ_I = (1/N) * sqrt(sum(σ_d^2))
  const sumSigmaSq = recentCalLogs.reduce((acc, l) => {
    const s = estimateDayIntakeSigma(l);
    return acc + s * s;
  }, 0);
  const intakeUncertaintyKcal =
    recentCalLogs.length > 0
      ? Math.round(Math.sqrt(sumSigmaSq) / recentCalLogs.length)
      : null;

  // Dados de exercício e eat-back médio (65%) — inclui qualquer dia com gasto > 0 (AUD-P2-10)
  const trainingLogs = last14.filter(
    (l) =>
      typeof l.caloriesBurned === 'number' &&
      Number.isFinite(l.caloriesBurned) &&
      l.caloriesBurned > 0,
  );
  const trainingDaysCount = trainingLogs.length;
  const exerciseBurnValues = trainingLogs.map((l) => l.caloriesBurned as number);
  const avgExerciseBurn = safeAvg(exerciseBurnValues);

  const avgExerciseEatback = safeAvg(
    recentCalLogs.map((l) => {
      const burned =
        typeof l.caloriesBurned === 'number' && Number.isFinite(l.caloriesBurned) && l.caloriesBurned > 0
          ? l.caloriesBurned
          : 0;
      return Math.round(burned * EXERCISE_EATBACK_FACTOR);
    }),
  );

  // TDEE Total empírico e TDEE Base empírico (compatível com meta base + 65% eat-back)
  const tdeeTotalEmpirical =
    avgCaloriesIn !== null && Number.isFinite(avgCaloriesIn - trendKgPerDay * ENERGY_PER_KG_TISSUE)
      ? Math.round(avgCaloriesIn - trendKgPerDay * ENERGY_PER_KG_TISSUE)
      : null;

  const tdeeEmpirical =
    tdeeTotalEmpirical !== null
      ? Math.round(tdeeTotalEmpirical - (avgExerciseEatback ?? 0))
      : null;

  // Proposta determinística do motor unificado para supervisão pela IA Árbitro
  const recommendedBaseTarget = recalculateAdaptiveTarget(sorted, [settings], now);

  // Compliance calórico: % de dias dentro de ±150 kcal da meta diária ajustada com eat-back (65%)
  const baseTarget = settings.currentCalorieTarget;
  const compliantDays = recentCalLogs.filter((l) => {
    if (isOffDietTier(l.adherenceTier)) return false;
    const burned =
      typeof l.caloriesBurned === 'number' && Number.isFinite(l.caloriesBurned) && l.caloriesBurned > 0
        ? l.caloriesBurned
        : 0;
    const dayBonus = Math.round(burned * EXERCISE_EATBACK_FACTOR);
    const effectiveDayTarget = baseTarget + dayBonus;
    return Math.abs((l.caloriesConsumed as number) - effectiveDayTarget) <= 150;
  }).length;
  const calorieCompliance =
    recentCalLogs.length > 0 ? Math.round((compliantDays / recentCalLogs.length) * 100) : 0;

  // Proteína média uniforme 1/N por kg de peso
  const proteinValues = last14
    .filter(
      (l) =>
        typeof l.proteinConsumed === 'number' &&
        Number.isFinite(l.proteinConsumed) &&
        l.proteinConsumed >= 0 &&
        getLoggingModeWeight(l.loggingMode, true) > 0,
    )
    .map((l) => l.proteinConsumed as number);
  const weightValues = recentWeights.map((l) => l.weight as number);
  const avgProtein = safeAvg(proteinValues);
  const avgWeight = safeAvg(weightValues);
  const avgProteinPerKg =
    avgProtein !== null && avgWeight !== null && avgWeight > 0
      ? parseFloat((avgProtein / avgWeight).toFixed(2))
      : null;

  return {
    tdeeEmpirical,
    tdeeTotalEmpirical,
    recommendedBaseTarget,
    weightTrendKgPerWeek,
    avgCaloriesIn: avgCaloriesIn !== null ? Math.round(avgCaloriesIn) : null,
    intakeUncertaintyKcal,
    calorieCompliance,
    avgProteinPerKg,
    weightEntriesCount,
    calorieEntriesCount,
    effectiveCalorieDays,
    exactDaysCount,
    estimatedDaysCount,
    loggingModeCounts,
    adherenceBreakdown,
    avgExerciseBurn: avgExerciseBurn !== null ? Math.round(avgExerciseBurn) : null,
    avgExerciseEatback: avgExerciseEatback !== null ? Math.round(avgExerciseEatback) : null,
    trainingDaysCount,
    confidence,
  };
}

// ---------------------------------------------------------------------------
// buildWeekSummary
//
// Cria o snapshot semanal (janela exata de 7 dias corridos em BRT) armazenado
// em AiReport.weekSummary e passado como contexto histórico ao próximo ciclo.
// ---------------------------------------------------------------------------
export function buildWeekSummary(
  logs: DailyLog[],
  signals: MotorSignals,
  now: Date = new Date(),
): WeekSummary {
  const windowStart7 = getWindowStartISODate(7, now);
  const sorted = deduplicateAndSortLogs(logs);
  const last7 = sorted.filter((l) => l.date >= windowStart7);

  const sleepValues = last7
    .map((l) => l.sleepHours)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const waterValues = last7
    .map((l) => l.waterIntake)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const stressValues = last7
    .map((l) => l.stressLevel)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 1);
  const calValues = last7
    .filter(
      (l) =>
        typeof l.caloriesConsumed === 'number' &&
        Number.isFinite(l.caloriesConsumed) &&
        l.caloriesConsumed >= 0 &&
        getLoggingModeWeight(l.loggingMode, true) > 0,
    )
    .map((l) => l.caloriesConsumed as number);
  const proteinValues = last7
    .filter(
      (l) =>
        typeof l.proteinConsumed === 'number' &&
        Number.isFinite(l.proteinConsumed) &&
        l.proteinConsumed >= 0 &&
        getLoggingModeWeight(l.loggingMode, true) > 0,
    )
    .map((l) => l.proteinConsumed as number);
  const weightValues = last7
    .map((l) => l.weight)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

  const avgProtein = safeAvg(proteinValues);
  const avgWeight = safeAvg(weightValues);
  const avgProteinPerKg =
    avgProtein !== null && avgWeight !== null && avgWeight > 0
      ? parseFloat((avgProtein / avgWeight).toFixed(2))
      : null;

  const trainingDays: Record<string, number> = {};
  for (const log of last7) {
    trainingDays[log.trainingType] = (trainingDays[log.trainingType] ?? 0) + 1;
  }

  const fmt = (v: number | null, decimals = 1) =>
    v !== null && Number.isFinite(v) ? parseFloat(v.toFixed(decimals)) : null;

  return {
    weekOf: last7[0]?.date ?? getLocalISODate(now),
    avgCalories: fmt(safeAvg(calValues), 0),
    avgProteinG: fmt(avgProtein, 1),
    avgProteinPerKg,
    avgSleepHours: fmt(safeAvg(sleepValues), 1),
    avgWaterMl: fmt(safeAvg(waterValues), 0),
    avgStressLevel: fmt(safeAvg(stressValues), 1),
    weightTrendKgPerWeek: signals.weightTrendKgPerWeek,
    calorieCompliance: signals.calorieCompliance,
    exactDaysCount: signals.exactDaysCount,
    estimatedDaysCount: signals.estimatedDaysCount,
    effectiveCalorieDays: signals.effectiveCalorieDays,
    adherenceBreakdown: signals.adherenceBreakdown,
    trainingDays,
  };
}
