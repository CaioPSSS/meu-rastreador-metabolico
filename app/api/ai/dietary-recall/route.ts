import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { EXERCISE_EATBACK_FACTOR } from '@/lib/metabolicAlgo';
import { getDaysAgoLocalISODate } from '@/lib/dateUtils';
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

export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { date, recallText, adherenceTier, proteinTier, isPartial } = body;

    if (!date || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: 'Data inválida (formato esperado: YYYY-MM-DD).' }, { status: 400 });
    }

    if (!recallText || typeof recallText !== 'string' || recallText.trim().length < 5) {
      return NextResponse.json(
        { error: 'Descreva brevemente o que você comeu para gerar a estimativa.' },
        { status: 400 },
      );
    }

    const normalizedTier = normalizeAdherenceTier(adherenceTier);
    if (!normalizedTier) {
      return NextResponse.json({ error: 'Nível da escala qualitativa inválido.' }, { status: 400 });
    }

    const normalizedProtein = normalizeProteinTier(proteinTier);
    const fourteenDaysAgo = getDaysAgoLocalISODate(14);

    // Buscar contexto real do usuário em paralelo
    const [settings, dayLog, dayMeals, recentTrackedLogs, recentMeals] = await Promise.all([
      prisma.userSettings.findUnique({ where: { id: 'singleton' } }),
      prisma.dailyLog.findUnique({ where: { date } }),
      prisma.meal.findMany({
        where: { date },
        include: { items: true },
        orderBy: { order: 'asc' },
      }),
      prisma.dailyLog.findMany({
        where: {
          date: { gte: fourteenDaysAgo },
          loggingMode: 'tracked',
          caloriesConsumed: { not: null },
        },
        orderBy: { date: 'desc' },
      }),
      prisma.meal.findMany({
        where: {
          date: { gte: fourteenDaysAgo, not: date },
        },
        include: { items: true },
      }),
    ]);

    if (!settings) {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 400 });
    }

    // Proteína e peso médios dos dias exatos recentes
    const trackedProteins = recentTrackedLogs
      .map((l) => l.proteinConsumed)
      .filter((p): p is number => p !== null && p > 0);
    const baselineProteinG =
      trackedProteins.length > 0
        ? Math.round(trackedProteins.reduce((s, v) => s + v, 0) / trackedProteins.length)
        : null;

    const latestWeightLog = recentTrackedLogs.find((l) => l.weight !== null);
    const scaleConfig = normalizeAdherenceScaleConfig(settings.adherenceScaleConfig);

    const scaleEstimate = computeScaleEstimate({
      baseCalorieTarget: settings.currentCalorieTarget,
      caloriesBurned: dayLog?.caloriesBurned ?? null,
      eatbackFactor: EXERCISE_EATBACK_FACTOR,
      adherenceTier: normalizedTier,
      proteinTier: normalizedProtein,
      baselineProteinG,
      userWeightKg: latestWeightLog?.weight ?? null,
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
        const itemNames = meal.items.map((i) => i.name).slice(0, 4).join(', ');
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
      recallText: recallText.trim(),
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
    const message = error instanceof Error ? error.message : 'Erro ao processar recordatório alimentar.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
