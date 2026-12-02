'use client';

import { useEffect, useState } from 'react';

import {
  AdherenceScaleConfig,
  AdherenceTier,
  LoggingMode,
  ProteinTier,
  RecallBreakdownItem,
  normalizeAdherenceScaleConfig,
  normalizeAdherenceTier,
  normalizeLoggingMode,
  normalizeProteinTier,
} from '@/lib/retrospectiveConfig';

export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'member';
}

export interface Log {
  date: string;
  weight: number | null;
  caloriesConsumed: number | null;
  caloriesBurned: number | null;
  grossCaloriesBurned?: number | null;
  netCaloriesBurned?: number | null;
  bmrDeductedCalories?: number | null;
  trainingType: string;
  workoutTitle?: string | null;
  workoutDurationMin?: number | null;
  workoutSource?: string | null;
  workoutSyncVersion?: number | null;
  sleepHours: number | null;
  waterIntake: number | null;
  stressLevel: number | null;
  mood: string | null;
  proteinConsumed: number | null;
  carbsConsumed?: number | null;
  fatConsumed?: number | null;
  waistCircumference: number | null;
  loggingMode?: LoggingMode;
  adherenceTier?: AdherenceTier | null;
  proteinTier?: ProteinTier | null;
  retrospectiveCalories?: number | null;
  retrospectiveProtein?: number | null;
  retrospectiveCaloriesMin?: number | null;
  retrospectiveCaloriesMax?: number | null;
  recallText?: string | null;
  recallBreakdown?: RecallBreakdownItem[] | null;
}

export interface Settings {
  currentCalorieTarget: number;
  previousCalorieTarget?: number | null;
  age: number;
  height: number;
  gender?: string;
  activityLevel?: number;
  goal: string;
  weeklyRate: number;
  lastRecalcAt: string | null;   // ISO timestamp do último recálculo
  recalcReason: string | null;   // 'weekly_cycle' | 'ai_decision' | 'initial' | 'phase_change' | 'manual_override'
  adherenceScaleConfig?: AdherenceScaleConfig;
}

export interface SetupFormState {
  age: string;
  height: string;
  weight: string;
  gender: string;
  activityLevel: string;
  goal: string;
  weeklyRate: string;
}

export interface LogFormState {
  date: string;
  weight: string;
  caloriesBurned: string;
  trainingType: string;
  sleepHours: string;
  waterIntake: string;
  stressLevel: string;
  mood: string;
  waistCircumference: string;
}

function normalizeLogRecord(raw: Log): Log {
  return {
    ...raw,
    grossCaloriesBurned: raw.grossCaloriesBurned ?? raw.caloriesBurned ?? null,
    netCaloriesBurned: raw.netCaloriesBurned ?? null,
    bmrDeductedCalories: raw.bmrDeductedCalories ?? null,
    workoutTitle: raw.workoutTitle ?? null,
    workoutDurationMin: raw.workoutDurationMin ?? null,
    workoutSource: raw.workoutSource ?? null,
    workoutSyncVersion: raw.workoutSyncVersion ?? null,
    loggingMode: normalizeLoggingMode(raw.loggingMode),
    adherenceTier: normalizeAdherenceTier(raw.adherenceTier),
    proteinTier: normalizeProteinTier(raw.proteinTier),
    retrospectiveCalories: raw.retrospectiveCalories ?? null,
    retrospectiveProtein: raw.retrospectiveProtein ?? null,
    retrospectiveCaloriesMin: raw.retrospectiveCaloriesMin ?? null,
    retrospectiveCaloriesMax: raw.retrospectiveCaloriesMax ?? null,
    recallText: raw.recallText ?? null,
    recallBreakdown: Array.isArray(raw.recallBreakdown) ? raw.recallBreakdown : null,
  };
}

export function useMetabolicData(
  initialSettings: Settings | null = null,
  initialLogs: Log[] = [],
  initialInsights: string[] = [],
) {
  const [settings, setSettings] = useState<Settings | null>(
    initialSettings
      ? {
          ...initialSettings,
          adherenceScaleConfig: normalizeAdherenceScaleConfig(initialSettings.adherenceScaleConfig),
        }
      : null,
  );
  const [logs, setLogs] = useState<Log[]>(initialLogs.map(normalizeLogRecord));
  const [insights, setInsights] = useState<string[]>(initialInsights);
  const [initialLoading, setInitialLoading] = useState(initialSettings === null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refresh() {
    setIsRefreshing(true);
    try {
      const [resSetup, resLogs] = await Promise.all([
        fetch('/api/setup'),
        fetch('/api/logs'),
      ]);

      if (resSetup.status === 401 || resLogs.status === 401) {
        if (typeof window !== 'undefined') {
          window.location.href = '/api/auth/logout';
        }
        return;
      }

      if (!resSetup.ok || !resLogs.ok) {
        throw new Error('Falha ao carregar os dados.');
      }

      const setupData = await resSetup.json();
      const dataLogs = await resLogs.json();

      setSettings(
        setupData
          ? {
              ...setupData,
              adherenceScaleConfig: normalizeAdherenceScaleConfig(setupData.adherenceScaleConfig),
            }
          : null,
      );
      setLogs(Array.isArray(dataLogs.logs) ? dataLogs.logs.map(normalizeLogRecord) : []);
      setInsights(dataLogs.insights || []);
      setError(null);
    } catch (cause) {
      console.error(cause);
      setError('Erro ao sincronizar os dados.');
    } finally {
      setInitialLoading(false);
      setIsRefreshing(false);
    }
  }

  useEffect(() => {
    if (initialSettings === null) {
      const fetchData = async () => {
        await refresh();
      };

      void fetchData();
    }
  }, [initialSettings]);

  async function addLog(logForm: LogFormState) {
    // Preservar caloriesConsumed, proteinConsumed e metadados retrospectivos do log existente
    const existingLog = logs.find((l) => l.date === logForm.date);
    const nextCaloriesBurned = logForm.caloriesBurned ? Math.round(Number(logForm.caloriesBurned)) : null;
    const sameBurned = nextCaloriesBurned === (existingLog?.caloriesBurned ?? null);

    const optimisticLog: Log = {
      date: logForm.date,
      weight: logForm.weight ? Number(logForm.weight) : null,
      caloriesConsumed: existingLog?.caloriesConsumed ?? null,
      caloriesBurned: nextCaloriesBurned,
      grossCaloriesBurned: nextCaloriesBurned,
      netCaloriesBurned: sameBurned ? (existingLog?.netCaloriesBurned ?? null) : null,
      bmrDeductedCalories: sameBurned ? (existingLog?.bmrDeductedCalories ?? null) : null,
      trainingType: logForm.trainingType,
      workoutTitle: sameBurned ? (existingLog?.workoutTitle ?? null) : null,
      workoutSource: sameBurned ? (existingLog?.workoutSource ?? null) : 'manual',
      sleepHours: logForm.sleepHours ? Number(logForm.sleepHours) : null,
      waterIntake: logForm.waterIntake ? Number(logForm.waterIntake) : null,
      stressLevel: logForm.stressLevel ? Number(logForm.stressLevel) : null,
      mood: logForm.mood || null,
      proteinConsumed: existingLog?.proteinConsumed ?? null,
      waistCircumference: logForm.waistCircumference ? Number(logForm.waistCircumference) : null,
      loggingMode: existingLog?.loggingMode ?? 'tracked',
      adherenceTier: existingLog?.adherenceTier ?? null,
      proteinTier: existingLog?.proteinTier ?? null,
      retrospectiveCalories: existingLog?.retrospectiveCalories ?? null,
      retrospectiveProtein: existingLog?.retrospectiveProtein ?? null,
      retrospectiveCaloriesMin: existingLog?.retrospectiveCaloriesMin ?? null,
      retrospectiveCaloriesMax: existingLog?.retrospectiveCaloriesMax ?? null,
      recallText: existingLog?.recallText ?? null,
      recallBreakdown: existingLog?.recallBreakdown ?? null,
    };

    const backupLogs = logs;
    setLogs((currentLogs) => {
      const filteredLogs = currentLogs.filter((entry) => entry.date !== optimisticLog.date);
      return [optimisticLog, ...filteredLogs].sort((a, b) => b.date.localeCompare(a.date));
    });

    try {
      const response = await fetch('/api/logs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(logForm),
      });

      if (!response.ok) {
        throw new Error('Falha ao salvar o registro.');
      }

      await refresh();
    } catch (cause) {
      console.error(cause);
      setLogs(backupLogs);
      throw cause;
    }
  }

  return {
    settings,
    logs,
    insights,
    loading: initialLoading,
    isRefreshing,
    error,
    refresh,
    setError,
    addLog,
  };
}
