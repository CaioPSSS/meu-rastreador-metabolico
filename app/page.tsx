import { redirect } from 'next/navigation';
import DashboardClient from './components/DashboardClient';
import { prisma } from '@/lib/prisma';
import { generateInsights } from '@/lib/metabolicAlgo';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import {
  normalizeAdherenceScaleConfig,
  normalizeAdherenceTier,
  normalizeLoggingMode,
  normalizeProteinTier,
  RecallBreakdownItem,
} from '@/lib/retrospectiveConfig';

// Desativa o cache estático do Next.js para esta rota inteira
export const dynamic = 'force-dynamic';

export default async function Home() {
  const user = await getAuthenticatedUser();
  if (!user) {
    redirect('/api/auth/logout');
  }

  const [settings, logs] = await Promise.all([
    prisma.userSettings.findUnique({ where: { userId: user.id } }),
    prisma.dailyLog.findMany({
      where: { userId: user.id },
      orderBy: { date: 'desc' },
      take: 90,
    }),
  ]);

  const fullLogs = logs.map((log) => ({
    date: log.date,
    weight: log.weight ?? null,
    caloriesConsumed: log.caloriesConsumed ?? null,
    caloriesBurned: log.caloriesBurned ?? null,
    grossCaloriesBurned: log.grossCaloriesBurned ?? log.caloriesBurned ?? null,
    netCaloriesBurned: log.netCaloriesBurned ?? null,
    bmrDeductedCalories: log.bmrDeductedCalories ?? null,
    trainingType: log.trainingType ?? 'Descanso',
    workoutTitle: log.workoutTitle ?? null,
    workoutDurationMin: log.workoutDurationMin ?? null,
    workoutSource: log.workoutSource ?? null,
    workoutSyncVersion: log.workoutSyncVersion ?? null,
    sleepHours: log.sleepHours ?? null,
    waterIntake: log.waterIntake ?? null,
    stressLevel: log.stressLevel ?? null,
    mood: log.mood ?? null,
    proteinConsumed: log.proteinConsumed ?? null,
    carbsConsumed: log.carbsConsumed ?? null,
    fatConsumed: log.fatConsumed ?? null,
    waistCircumference: log.waistCircumference ?? null,
    loggingMode: normalizeLoggingMode(log.loggingMode),
    adherenceTier: normalizeAdherenceTier(log.adherenceTier),
    proteinTier: normalizeProteinTier(log.proteinTier),
    retrospectiveCalories: log.retrospectiveCalories ?? null,
    retrospectiveProtein: log.retrospectiveProtein ?? null,
    retrospectiveCaloriesMin: log.retrospectiveCaloriesMin ?? null,
    retrospectiveCaloriesMax: log.retrospectiveCaloriesMax ?? null,
    recallText: log.recallText ?? null,
    recallBreakdown: Array.isArray(log.recallBreakdown)
      ? (log.recallBreakdown as unknown as RecallBreakdownItem[])
      : null,
  }));

  const formattedSettings = settings
    ? {
        ...settings,
        lastRecalcAt: settings.lastRecalcAt?.toISOString() || null,
        adherenceScaleConfig: normalizeAdherenceScaleConfig(settings.adherenceScaleConfig),
      }
    : null;

  const insights = generateInsights(logs, settings ? [settings] : []);

  return (
    <DashboardClient
      currentUser={user}
      initialSettings={formattedSettings}
      initialLogs={fullLogs}
      initialInsights={insights}
    />
  );
}
