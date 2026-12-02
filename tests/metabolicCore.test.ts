import { describe, expect, it } from 'vitest';
import type { DailyLog, UserSettings } from '@prisma/client';
import {
  ENERGY_PER_KG_TISSUE,
  EXERCISE_EATBACK_FACTOR,
  calculateEWMATrend,
  calculateInitialTarget,
  generateInsights,
  normalizeWeeklyRateForGoal,
  recalculateAdaptiveTarget,
} from '@/lib/metabolicAlgo';
import { computeMotorSignals } from '@/lib/motorSignals';
import {
  computeDynamicPartialWeight,
  computeScaleEstimate,
  normalizeAdherenceScaleConfig,
} from '@/lib/retrospectiveConfig';
import { getLocalISODate, shiftISODate } from '@/lib/dateUtils';

function makeSettings(overrides: Partial<UserSettings> = {}): UserSettings {
  return {
    id: 'settings_1',
    userId: 'user_1',
    age: 30,
    height: 178,
    gender: 'M',
    activityLevel: 1.55,
    goal: 'loss',
    weeklyRate: -0.5,
    currentCalorieTarget: 2200,
    previousCalorieTarget: null,
    lastRecalcAt: null,
    recalcReason: 'initial',
    adherenceScaleConfig: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeLog(overrides: Partial<DailyLog> & { date: string }): DailyLog {
  return {
    id: `log_${overrides.date}`,
    userId: 'user_1',
    weight: 80,
    caloriesConsumed: 2000,
    caloriesBurned: 0,
    grossCaloriesBurned: null,
    netCaloriesBurned: null,
    bmrDeductedCalories: null,
    trainingType: 'Descanso',
    workoutTitle: null,
    workoutDurationMin: null,
    workoutSessionRpe: null,
    workoutSource: null,
    workoutSyncVersion: null,
    workoutActivities: null,
    workoutSyncedAt: null,
    sleepHours: 7.5,
    waterIntake: 2800,
    stressLevel: 2,
    mood: 'Bom',
    proteinConsumed: 150,
    carbsConsumed: 200,
    fatConsumed: 60,
    waistCircumference: null,
    loggingMode: 'tracked',
    adherenceTier: null,
    proteinTier: null,
    retrospectiveCalories: null,
    retrospectiveProtein: null,
    retrospectiveCaloriesMin: null,
    retrospectiveCaloriesMax: null,
    recallText: null,
    recallBreakdown: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('Metabolic Core & Signals (Waves 1–2)', () => {
  it('clamps prescribed initial target using BMR/gender bounds and aligns goal/weeklyRate', () => {
    const smallFemale = calculateInitialTarget({
      age: 65,
      height: 150,
      weight: 40,
      gender: 'F',
      activityLevel: 1.2,
      goal: 'loss',
      weeklyRate: -1.0,
    });
    expect(smallFemale).toBeGreaterThanOrEqual(1200);
    expect(normalizeWeeklyRateForGoal('maintenance', -0.5)).toBe(0);
    expect(normalizeWeeklyRateForGoal('gain', -0.3)).toBe(0.3);
    expect(normalizeWeeklyRateForGoal('loss', 0.4)).toBe(-0.4);
  });

  it('fixes inverted stability zone: cuts target when gaining +0.5kg/wk despite exact adherence', () => {
    const today = getLocalISODate();
    const settings = makeSettings({ currentCalorieTarget: 2500, goal: 'loss', weeklyRate: -0.5 });
    const logs = Array.from({ length: 14 }, (_, idx) =>
      makeLog({
        date: shiftISODate(today, -(13 - idx)),
        weight: Number((80 + idx * (0.5 / 7)).toFixed(3)),
        caloriesConsumed: 2500,
      }),
    );

    const next = recalculateAdaptiveTarget(logs, [settings]);
    expect(next).toBe(2300);
  });

  it('holds steady inside true ±0.10 kg/wk rate deadband', () => {
    const today = getLocalISODate();
    const settings = makeSettings({ currentCalorieTarget: 2000, goal: 'loss', weeklyRate: -0.5 });
    const logs = Array.from({ length: 14 }, (_, idx) =>
      makeLog({
        date: shiftISODate(today, -(13 - idx)),
        weight: Number((80 - idx * (0.48 / 7)).toFixed(3)),
        caloriesConsumed: 2000,
      }),
    );

    expect(recalculateAdaptiveTarget(logs, [settings])).toBe(2000);
  });

  it('converges 12-week exercising athlete without +0.80E double-counting or 6200/7700 bias', () => {
    const trueBaseTDEE = 2200;
    const exercise = 400;
    const eatback = Math.round(exercise * EXERCISE_EATBACK_FACTOR); // 260
    const trueTotalTDEE = trueBaseTDEE + exercise; // 2600
    const settings = makeSettings({ currentCalorieTarget: 2200, weeklyRate: -0.5 });

    const today = getLocalISODate();
    const totalDays = 84;
    let weight = 85;
    const logs: DailyLog[] = [];

    for (let d = 0; d < totalDays; d++) {
      const intake = settings.currentCalorieTarget + eatback;
      weight += (intake - trueTotalTDEE) / ENERGY_PER_KG_TISSUE;
      logs.push(
        makeLog({
          date: shiftISODate(today, -(totalDays - 1 - d)),
          weight: Number(weight.toFixed(4)),
          caloriesConsumed: intake,
          caloriesBurned: exercise,
          trainingType: 'Musculação',
        }),
      );
      if (d >= 13 && (d + 1) % 7 === 0) {
        const shift = totalDays - 1 - d;
        const shifted = logs.map((l) => ({ ...l, date: shiftISODate(l.date, shift) }));
        settings.currentCalorieTarget = recalculateAdaptiveTarget(shifted, [settings]);
      }
    }

    // Optimal base target = 2600 - 550 - 260 = 1790 kcal
    expect(Math.abs(settings.currentCalorieTarget - 1790)).toBeLessThanOrEqual(60);
  });

  it('eliminates MNAR bias with uniform 1/N mean and propagates intake uncertainty', () => {
    const today = getLocalISODate();
    const settings = makeSettings({ currentCalorieTarget: 2000 });
    const logs = Array.from({ length: 14 }, (_, idx) => {
      const isScale = idx >= 8;
      return makeLog({
        date: shiftISODate(today, -(13 - idx)),
        weight: 80 - idx * 0.02,
        caloriesConsumed: isScale ? 3000 : 2000,
        loggingMode: isScale ? 'retrospective_scale' : 'tracked',
        adherenceTier: isScale ? 'off_diet' : null,
        retrospectiveCaloriesMin: isScale ? 2600 : null,
        retrospectiveCaloriesMax: isScale ? 3400 : null,
      });
    });

    const signals = computeMotorSignals(logs, settings);
    expect(signals.avgCaloriesIn).toBe(Math.round((8 * 2000 + 6 * 3000) / 14));
    expect(signals.intakeUncertaintyKcal).toBeGreaterThanOrEqual(40);
  });

  it('counts exercise burn on Descanso days symmetrically and supports dynamic partial weights', () => {
    const today = getLocalISODate();
    const settings = makeSettings();
    const logs = Array.from({ length: 14 }, (_, idx) =>
      makeLog({
        date: shiftISODate(today, -(13 - idx)),
        weight: 80 - idx * 0.05,
        caloriesBurned: idx % 2 === 0 ? 350 : 0,
        trainingType: 'Descanso',
      }),
    );

    const signals = computeMotorSignals(logs, settings);
    expect(signals.trainingDaysCount).toBe(7);
    expect(signals.avgExerciseBurn).toBe(350);

    expect(computeDynamicPartialWeight(2000, 400, false)).toBe(0.88);
    expect(computeDynamicPartialWeight(2000, 1600, false)).toBe(0.52);
  });

  it('allows 0x protein factor calibration and never poisons engine with NaN', () => {
    const cfg = normalizeAdherenceScaleConfig({ proteinFactor: { low: 0 } });
    expect(cfg.proteinFactor.low).toBe(0);

    const est = computeScaleEstimate({
      baseCalorieTarget: 2000,
      adherenceTier: 'off_diet',
      userWeightKg: 80,
    });
    expect(est.estimatedCalories).toBe(3000);
    // Default off_diet protein multiplier is 0.85x (144g * 0.85 = 122g)
    expect(est.estimatedProtein).toBe(122);

    const today = getLocalISODate();
    const badLogs = [
      makeLog({
        date: today,
        weight: Number.NaN,
        caloriesConsumed: Number.NaN,
        proteinConsumed: Number.NaN,
      }),
    ];
    const settings = makeSettings();
    expect(Number.isFinite(recalculateAdaptiveTarget(badLogs, [settings]))).toBe(true);
    const trend = calculateEWMATrend(badLogs);
    expect(Number.isFinite(trend.trendKgPerDay)).toBe(true);
    for (const line of generateInsights(badLogs, [settings])) {
      expect(line).not.toContain('NaN');
    }
  });
});
