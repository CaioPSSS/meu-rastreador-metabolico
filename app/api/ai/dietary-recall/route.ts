import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getExerciseCalorieSummary } from '@/lib/metabolicAlgo';
import { getWindowStartISODate } from '@/lib/dateUtils';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import {
  computeScaleEstimate,
  normalizeAdherenceScaleConfig,
  normalizeAdherenceTier,
  normalizeProteinTier,
} from '@/lib/retrospectiveConfig';
import {
  AlreadyTrackedContext,
  TypicalMealProfileEntry,
  estimateDietaryRecall,
} from '@/lib/ai/dietaryRecallEstimate';
import { dietaryRecallPostSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';
import { checkRateLimit } from '@/lib/rateLimit';

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const rateLimited = checkRateLimit(request, {
    scope: 'ai:dietary-recall',
    maxRequests: 15,
    windowMs: 10 * 60 * 1000,
  });
  if (rateLimited) return rateLimited;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = dietaryRecallPostSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  const { date, recallText, adherenceTier, proteinTier, isPartial } = parsed.data;
  const normalizedTier = normalizeAdherenceTier(adherenceTier)!;
  const normalizedProtein = normalizeProteinTier(proteinTier);
  const windowStart14 = getWindowStartISODate(14);

  try {
    // Buscar contexto real do usuário em paralelo
    const [settings, dayLog, dayMeals, recentTrackedLogs, latestWeightLog, recentMeals] = await Promise.all([
      prisma.userSettings.findUnique({ where: { userId } }),
      prisma.dailyLog.findUnique({ where: { userId_date: { userId, date } } }),
      prisma.meal.findMany({
        where: { userId, date },
        include: { items: true },
        orderBy: { order: 'asc' },
      }),
      prisma.dailyLog.findMany({
        where: {
          userId,
          date: { gte: windowStart14 },
          loggingMode: 'tracked',
          caloriesConsumed: { not: null },
        },
        orderBy: { date: 'desc' },
      }),
      prisma.dailyLog.findFirst({
        where: { userId, weight: { not: null } },
        orderBy: { date: 'desc' },
        select: { weight: true },
      }),
      prisma.meal.findMany({
        where: {
          userId,
          date: { gte: windowStart14, not: date },
        },
        include: { items: true },
      }),
    ]);

    if (!settings) {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 400 });
    }

    const trackedProteins = recentTrackedLogs
      .map((l) => l.proteinConsumed)
      .filter((p): p is number => p !== null && p > 0);
    const baselineProteinG =
      trackedProteins.length > 0
        ? Math.round(trackedProteins.reduce((s, v) => s + v, 0) / trackedProteins.length)
        : null;

    const scaleConfig = normalizeAdherenceScaleConfig(settings.adherenceScaleConfig);

    const scaleEstimate = computeScaleEstimate({
      baseCalorieTarget: settings.currentCalorieTarget,
      caloriesBurned: getExerciseCalorieSummary(dayLog).dietCredit,
      eatbackFactor: 1,
      adherenceTier: normalizedTier,
      proteinTier: normalizedProtein,
      baselineProteinG,
      userWeightKg: dayLog?.weight ?? latestWeightLog?.weight ?? null,
      scaleConfig,
    });

    // Construir perfil típico das refeições pesadas dos últimos 14 dias exatos
    const trackedDateSet = new Set(recentTrackedLogs.map((l) => l.date));
    const mealAccumulator: Record<
      string,
      { label: string; cal: number; prot: number; carb: number; fat: number; count: number }
    > = {};

    for (const meal of recentMeals) {
      if (!trackedDateSet.has(meal.date) || meal.items.length === 0) continue;
      const key = meal.name.trim().toLowerCase();
      const cal = meal.items.reduce((s, i) => s + (i.calories || 0), 0);
      const prot = meal.items.reduce((s, i) => s + (i.protein || 0), 0);
      const carb = meal.items.reduce((s, i) => s + (i.carbs || 0), 0);
      const fat = meal.items.reduce((s, i) => s + (i.fat || 0), 0);
      if (cal <= 0) continue;

      if (!mealAccumulator[key]) {
        mealAccumulator[key] = { label: meal.name.trim(), cal: 0, prot: 0, carb: 0, fat: 0, count: 0 };
      }
      mealAccumulator[key].cal += cal;
      mealAccumulator[key].prot += prot;
      mealAccumulator[key].carb += carb;
      mealAccumulator[key].fat += fat;
      mealAccumulator[key].count += 1;
    }

    const typicalMealProfile: TypicalMealProfileEntry[] = Object.values(mealAccumulator)
      .sort((a, b) => b.count - a.count)
      .slice(0, 6)
      .map((entry) => ({
        mealName: entry.label,
        avgCalories: Math.round(entry.cal / entry.count),
        avgProtein: Math.round(entry.prot / entry.count),
        avgCarbs: Math.round(entry.carb / entry.count),
        avgFat: Math.round(entry.fat / entry.count),
        sampleCount: entry.count,
      }));

    // Contexto de itens já pesados no dia (se modo parcial)
    let alreadyTracked: AlreadyTrackedContext | null = null;
    if (isPartial) {
      let totalCal = 0;
      let totalProt = 0;
      const mealsSummary: string[] = [];

      for (const meal of dayMeals) {
        if (meal.items.length === 0) continue;
        const mCal = Math.round(meal.items.reduce((s, i) => s + (i.calories || 0), 0));
        const mProt = Math.round(meal.items.reduce((s, i) => s + (i.protein || 0), 0));
        totalCal += mCal;
        totalProt += mProt;
        const itemNames = meal.items.map((i) => i.name).slice(0, 12).join(', ');
        mealsSummary.push(`${meal.name}: ${mCal} kcal / ${mProt}g prot (${itemNames})`);
      }

      if (totalCal > 0) {
        alreadyTracked = {
          totalCalories: totalCal,
          totalProtein: totalProt,
          mealsSummary,
        };
      }
    }

    const estimate = await estimateDietaryRecall({
      date,
      recallText,
      adherenceTier: normalizedTier,
      proteinTier: normalizedProtein,
      effectiveCalorieTarget: scaleEstimate.effectiveTarget,
      scaleEstimatedCalories: scaleEstimate.estimatedCalories,
      scaleEstimatedProtein: scaleEstimate.estimatedProtein,
      isPartial: Boolean(isPartial && alreadyTracked),
      alreadyTracked,
      typicalMealProfile,
    });

    return NextResponse.json({
      success: true,
      estimate,
      alreadyTracked,
      scaleAnchor: scaleEstimate,
    });
  } catch (error) {
    console.error('[api/ai/dietary-recall POST] Erro ao estimar recordatório:', error);
    return NextResponse.json(
      { error: 'Não foi possível estimar o recordatório alimentar no momento. Você pode salvar pela escala rápida.' },
      { status: 500 },
    );
  }
}
