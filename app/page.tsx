import DashboardClient from './components/DashboardClient';
import { prisma } from '@/lib/prisma';
import { generateInsights } from '@/lib/metabolicAlgo';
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
  const [settings, logs] = await Promise.all([
    prisma.userSettings.findUnique({ where: { id: 'singleton' } }),
    prisma.dailyLog.findMany({ orderBy: { date: 'desc' }, take: 90 }),
  ]);

  const fullLogs = logs.map((log) => ({
    date: log.date,
    weight: log.weight ?? null,
    caloriesConsumed: log.caloriesConsumed ?? null,
    caloriesBurned: log.caloriesBurned ?? null,
    trainingType: log.trainingType ?? 'Descanso',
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

  return <DashboardClient initialSettings={formattedSettings} initialLogs={fullLogs} initialInsights={insights} />;
}
