import { DailyLog, UserSettings } from '@prisma/client';
import { calculateEWMATrend, EXERCISE_EATBACK_FACTOR } from './metabolicAlgo';
import { getDaysAgoLocalISODate } from './dateUtils';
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
  tdeeEmpirical: number | null;
  weightTrendKgPerWeek: number | null;
  avgCaloriesIn: number | null;
  calorieCompliance: number;   // % de dias com consumo dentro de ±150 kcal da meta ajustada com exercício
  avgProteinPerKg: number | null;
  weightEntriesCount: number;
  calorieEntriesCount: number;
  effectiveCalorieDays: number; // Soma ponderada dos pesos de confiabilidade (1.0 / 0.75 / 0.65 / 0.40)
  exactDaysCount: number;       // Dias 100% pesados (loggingMode === 'tracked') com calorias
  estimatedDaysCount: number;   // Dias parciais completados + recordatório IA + escala rápida
  loggingModeCounts: Record<LoggingMode, number>;
  adherenceBreakdown: Partial<Record<AdherenceTier, number>>;
  avgExerciseBurn: number | null;   // Média de kcal gastas em dias de treino
  trainingDaysCount: number;        // Quantidade de dias de treino nos últimos 14 dias
  confidence: ConfidenceLevel; // Determinístico — baseado em qualidade e ponderação dos dados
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

function weightedAvg(entries: Array<{ value: number; weight: number }>): number | null {
  const totalWeight = entries.reduce((sum, e) => sum + e.weight, 0);
  if (totalWeight <= 0) return null;
  const weightedSum = entries.reduce((sum, e) => sum + e.value * e.weight, 0);
  return weightedSum / totalWeight;
}

// ---------------------------------------------------------------------------
// computeMotorSignals
//
// Calcula os sinais que alimentam a IA árbitro. Toda a confiança é determinada
// AQUI, com base em contagens objetivas e ponderação por qualidade de registro
// (a IA não autoavalia sua própria confiança).
//
// Pesos de confiabilidade por tipo de dia:
//   tracked:              1.00
//   partial_completed:    0.75
//   retrospective_recall: 0.65
//   retrospective_scale:  0.40
//   untracked:            0.00
//
// Regras de confidence (janela de 14 dias):
//   HIGH:   >= 10 dias efetivos E >= 7 dias exatos E >= 6 pesagens
//   MEDIUM: >= 7  dias efetivos E >= 4 dias exatos E >= 4 pesagens
//   LOW:    abaixo do mínimo → IA não é chamada, meta mantida com segurança
// ---------------------------------------------------------------------------
export function computeMotorSignals(
  logs: DailyLog[],
  settings: UserSettings,
): MotorSignals {
  const fourteenDaysAgoIso = getDaysAgoLocalISODate(14);

  const sorted = [...logs].sort((a, b) => a.date.localeCompare(b.date));
  const last14 = sorted.filter((l) => l.date >= fourteenDaysAgoIso);
  const last21 = sorted.slice(-21);

  const recentWeights = last14.filter((l) => l.weight !== null);
  const recentCalLogs = last14.filter((l) => {
    if (l.caloriesConsumed === null) return false;
    return getLoggingModeWeight(l.loggingMode, true) > 0;
  });

  const loggingModeCounts: Record<LoggingMode, number> = {
    tracked: 0,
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
    const hasCal = log.caloriesConsumed !== null;
    if (hasCal) {
      loggingModeCounts[mode] += 1;
      const w = getLoggingModeWeight(mode, true);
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

  // Com dados insuficientes, retornar apenas os contadores e distribuição
  if (confidence === 'low') {
    return {
      tdeeEmpirical: null,
      weightTrendKgPerWeek: null,
      avgCaloriesIn: null,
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
      trainingDaysCount: 0,
      confidence,
    };
  }

  // Tendência de peso via EWMA (janela de 21 dias para mais estabilidade)
  const { trendKgPerDay } = calculateEWMATrend(last21);
  const weightTrendKgPerWeek = parseFloat((trendKgPerDay * 7).toFixed(3));

  // Média PONDERADA de calorias consumidas (sem clamping artificial na ingestão diária)
  const weightedCalEntries = recentCalLogs.map((l) => ({
    value: l.caloriesConsumed as number,
    weight: getLoggingModeWeight(l.loggingMode, true),
  }));
  const avgCaloriesIn = weightedAvg(weightedCalEntries);

  // Dados de exercício para contexto da IA árbitro e TDEE empírico
  const trainingLogs = last14.filter(
    (l) => l.caloriesBurned && l.caloriesBurned > 0 && l.trainingType !== 'Descanso'
  );
  const trainingDaysCount = trainingLogs.length;
  const exerciseBurnValues = trainingLogs.map((l) => l.caloriesBurned as number);
  const avgExerciseBurn = safeAvg(exerciseBurnValues);

  const totalExerciseCalories = exerciseBurnValues.reduce((s, v) => s + v, 0);
  const avgExerciseBoost = (totalExerciseCalories / Math.max(1, last14.length)) * 0.15;

  // TDEE empírico: avgCalPonderada - (trendKgPerDay × 6200 kcal/kg de tecido misto) + boost direcional de exercício
  const ENERGY_PER_KG_MIXED = 6200;
  const tdeeEmpirical = avgCaloriesIn !== null
    ? Math.round(avgCaloriesIn - trendKgPerDay * ENERGY_PER_KG_MIXED + avgExerciseBoost)
    : null;

  // Compliance calórico: % de dias dentro de ±150 kcal da meta diária ajustada com eat-back (65%)
  // Dias explicitamente marcados como fuga alimentar (minor_deviation / off_diet / binge) contam fora do compliance.
  const baseTarget = settings.currentCalorieTarget;
  const compliantDays = recentCalLogs.filter((l) => {
    if (isOffDietTier(l.adherenceTier)) return false;
    const dayBonus = Math.round((l.caloriesBurned || 0) * EXERCISE_EATBACK_FACTOR);
    const effectiveDayTarget = baseTarget + dayBonus;
    return Math.abs((l.caloriesConsumed as number) - effectiveDayTarget) <= 150;
  }).length;
  const calorieCompliance = recentCalLogs.length > 0
    ? Math.round((compliantDays / recentCalLogs.length) * 100)
    : 0;

  // Proteína média PONDERADA por kg de peso
  const weightedProteinEntries = last14
    .filter((l) => l.proteinConsumed !== null && getLoggingModeWeight(l.loggingMode, true) > 0)
    .map((l) => ({
      value: l.proteinConsumed as number,
      weight: getLoggingModeWeight(l.loggingMode, true),
    }));
  const weightValues = last14
    .filter((l) => l.weight !== null)
    .map((l) => l.weight as number);
  const avgProtein = weightedAvg(weightedProteinEntries);
  const avgWeight = safeAvg(weightValues);
  const avgProteinPerKg =
    avgProtein !== null && avgWeight !== null && avgWeight > 0
      ? parseFloat((avgProtein / avgWeight).toFixed(2))
      : null;

  return {
    tdeeEmpirical,
    weightTrendKgPerWeek,
    avgCaloriesIn: avgCaloriesIn !== null ? Math.round(avgCaloriesIn) : null,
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
    trainingDaysCount,
    confidence,
  };
}

// ---------------------------------------------------------------------------
// buildWeekSummary
//
// Cria o snapshot semanal que é armazenado em AiReport.weekSummary
// e passado como contexto histórico para o próximo ciclo de IA.
// ---------------------------------------------------------------------------
export function buildWeekSummary(
  logs: DailyLog[],
  signals: MotorSignals,
): WeekSummary {
  const sorted = [...logs].sort((a, b) => a.date.localeCompare(b.date));
  const last7 = sorted.slice(-7);

  const sleepValues = last7.filter((l) => l.sleepHours !== null).map((l) => l.sleepHours as number);
  const waterValues = last7.filter((l) => l.waterIntake !== null).map((l) => l.waterIntake as number);
  const stressValues = last7.filter((l) => l.stressLevel !== null).map((l) => l.stressLevel as number);
  const weightedCalValues = last7
    .filter((l) => l.caloriesConsumed !== null && getLoggingModeWeight(l.loggingMode, true) > 0)
    .map((l) => ({
      value: l.caloriesConsumed as number,
      weight: getLoggingModeWeight(l.loggingMode, true),
    }));
  const weightedProteinValues = last7
    .filter((l) => l.proteinConsumed !== null && getLoggingModeWeight(l.loggingMode, true) > 0)
    .map((l) => ({
      value: l.proteinConsumed as number,
      weight: getLoggingModeWeight(l.loggingMode, true),
    }));
  const weightValues = last7.filter((l) => l.weight !== null).map((l) => l.weight as number);

  const avgProtein = weightedAvg(weightedProteinValues);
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
    v !== null ? parseFloat(v.toFixed(decimals)) : null;

  return {
    weekOf: last7[0]?.date ?? getDaysAgoLocalISODate(0),
    avgCalories: fmt(weightedAvg(weightedCalValues), 0),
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
