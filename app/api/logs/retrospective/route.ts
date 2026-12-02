import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { getExerciseCalorieSummary } from '@/lib/metabolicAlgo';
import { getWindowStartISODate, isValidCalendarISODate } from '@/lib/dateUtils';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import {
  LoggingMode,
  computeScaleEstimate,
  normalizeAdherenceScaleConfig,
  normalizeAdherenceTier,
  normalizeProteinTier,
} from '@/lib/retrospectiveConfig';
import { parseJsonBody, retrospectivePostSchema, zodErrorResponse } from '@/lib/validation';

/**
 * POST /api/logs/retrospective
 * Aceita um registro único OU um lote (`entries: [...]`) em transação atômica.
 * NÃO dispara recálculo de meta (Portão Semanal Único — AUD-P0-04).
 */
export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = retrospectivePostSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  const rawEntries = 'entries' in parsed.data ? parsed.data.entries : [parsed.data];

  try {
    const settings = await prisma.userSettings.findUnique({ where: { userId } });
    if (!settings) {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 400 });
    }

    const scaleConfig = normalizeAdherenceScaleConfig(settings.adherenceScaleConfig);
    const windowStart14 = getWindowStartISODate(14);
    const uniqueDates = Array.from(new Set(rawEntries.map((e) => e.date)));

    // Pré-carrega baseline e registros existentes em lote (evita N+1)
    const [recentTrackedLogs, recentWeightLog, existingLogs, existingMeals] = await Promise.all([
      prisma.dailyLog.findMany({
        where: {
          userId,
          date: { gte: windowStart14 },
          loggingMode: 'tracked',
          proteinConsumed: { not: null },
        },
        select: { proteinConsumed: true },
      }),
      prisma.dailyLog.findFirst({
        where: { userId, weight: { not: null } },
        orderBy: { date: 'desc' },
        select: { weight: true },
      }),
      prisma.dailyLog.findMany({
        where: { userId, date: { in: uniqueDates } },
      }),
      prisma.meal.findMany({
        where: { userId, date: { in: uniqueDates } },
        include: { items: true },
      }),
    ]);

    const proteinSamples = recentTrackedLogs
      .map((l) => l.proteinConsumed)
      .filter((p): p is number => p !== null && p > 0);
    const baselineProteinG =
      proteinSamples.length > 0
        ? Math.round(proteinSamples.reduce((s, v) => s + v, 0) / proteinSamples.length)
        : null;
    const latestWeightKg = recentWeightLog?.weight ?? null;

    const existingLogMap = new Map(existingLogs.map((l) => [l.date, l]));
    const mealsByDate = new Map<string, typeof existingMeals>();
    for (const m of existingMeals) {
      const list = mealsByDate.get(m.date) ?? [];
      list.push(m);
      mealsByDate.set(m.date, list);
    }

    const operations = rawEntries.map((entry) => {
      const adherenceTier = normalizeAdherenceTier(entry.adherenceTier)!;
      const proteinTier = normalizeProteinTier(entry.proteinTier);
      const existingLog = existingLogMap.get(entry.date);
      const dayMeals = mealsByDate.get(entry.date) ?? [];

      let trackedCalories = 0;
      let trackedProtein = 0;
      let hasTrackedItems = false;

      for (const meal of dayMeals) {
        if (meal.items.length > 0) hasTrackedItems = true;
        for (const item of meal.items) {
          trackedCalories += item.calories || 0;
          trackedProtein += item.protein || 0;
        }
      }

      const roundedTrackedCal = hasTrackedItems ? Math.round(trackedCalories) : 0;
      const roundedTrackedProt = hasTrackedItems ? Math.round(trackedProtein) : 0;

      const scaleFallback = computeScaleEstimate({
        baseCalorieTarget: settings.currentCalorieTarget,
        caloriesBurned: getExerciseCalorieSummary(existingLog).dietCredit,
        eatbackFactor: 1,
        adherenceTier,
        proteinTier,
        baselineProteinG,
        userWeightKg: existingLog?.weight ?? latestWeightKg,
        scaleConfig,
      });

      const hasExplicitCalories =
        typeof entry.estimatedCalories === 'number' && Number.isFinite(entry.estimatedCalories);
      const hasExplicitProtein =
        typeof entry.estimatedProtein === 'number' && Number.isFinite(entry.estimatedProtein);

      const isPartialMode = entry.mode === 'partial' && hasTrackedItems;
      const hasRecallText =
        typeof entry.recallText === 'string' && entry.recallText.trim().length > 0;
      const hasAiBreakdown =
        Array.isArray(entry.recallBreakdown) && entry.recallBreakdown.length > 0;

      // Só promove a retrospective_recall (peso 0.65) quando mode === 'recall' com estimativa IA real
      let loggingMode: LoggingMode;
      if (isPartialMode) {
        loggingMode = 'partial_completed';
      } else if (entry.mode === 'recall' && (hasAiBreakdown || hasExplicitCalories)) {
        loggingMode = 'retrospective_recall';
      } else {
        loggingMode = 'retrospective_scale';
      }

      let retrospectiveCalories: number;
      let retrospectiveProtein: number;
      let totalCaloriesConsumed: number;
      let totalProteinConsumed: number;
      let minCalories: number;
      let maxCalories: number;

      if (isPartialMode) {
        retrospectiveCalories = hasExplicitCalories
          ? Math.max(0, Math.round(entry.estimatedCalories as number))
          : Math.max(0, scaleFallback.estimatedCalories - roundedTrackedCal);

        retrospectiveProtein = hasExplicitProtein
          ? Math.max(0, Math.round(entry.estimatedProtein as number))
          : Math.max(0, scaleFallback.estimatedProtein - roundedTrackedProt);

        totalCaloriesConsumed = roundedTrackedCal + retrospectiveCalories;
        totalProteinConsumed = roundedTrackedProt + retrospectiveProtein;

        const minRemaining = Math.min(
          retrospectiveCalories,
          typeof entry.minCalories === 'number' && Number.isFinite(entry.minCalories)
            ? Math.max(0, Math.round(entry.minCalories))
            : Math.max(0, Math.round(retrospectiveCalories * 0.85)),
        );
        const maxRemaining = Math.max(
          retrospectiveCalories,
          typeof entry.maxCalories === 'number' && Number.isFinite(entry.maxCalories)
            ? Math.round(entry.maxCalories)
            : Math.round(retrospectiveCalories * 1.15),
        );

        minCalories = roundedTrackedCal + minRemaining;
        maxCalories = roundedTrackedCal + maxRemaining;
      } else {
        retrospectiveCalories = hasExplicitCalories
          ? Math.max(0, Math.round(entry.estimatedCalories as number))
          : scaleFallback.estimatedCalories;
        retrospectiveProtein = hasExplicitProtein
          ? Math.max(0, Math.round(entry.estimatedProtein as number))
          : scaleFallback.estimatedProtein;

        totalCaloriesConsumed = retrospectiveCalories;
        totalProteinConsumed = retrospectiveProtein;

        // Garante estritamente 0 <= minCalories <= totalCaloriesConsumed <= maxCalories
        minCalories = Math.min(
          totalCaloriesConsumed,
          typeof entry.minCalories === 'number' && Number.isFinite(entry.minCalories)
            ? Math.max(0, Math.round(entry.minCalories))
            : scaleFallback.minCalories,
        );
        maxCalories = Math.max(
          totalCaloriesConsumed,
          typeof entry.maxCalories === 'number' && Number.isFinite(entry.maxCalories)
            ? Math.round(entry.maxCalories)
            : scaleFallback.maxCalories,
        );
      }

      const cleanedRecallText = hasRecallText ? entry.recallText!.trim() : null;
      const recallBreakdownValue =
        entry.recallBreakdown !== undefined && entry.recallBreakdown !== null
          ? (entry.recallBreakdown as Prisma.InputJsonValue)
          : Prisma.JsonNull;

      return prisma.dailyLog.upsert({
        where: { userId_date: { userId, date: entry.date } },
        update: {
          caloriesConsumed: totalCaloriesConsumed,
          proteinConsumed: totalProteinConsumed,
          loggingMode,
          adherenceTier,
          proteinTier,
          retrospectiveCalories,
          retrospectiveProtein,
          retrospectiveCaloriesMin: minCalories,
          retrospectiveCaloriesMax: maxCalories,
          recallText: cleanedRecallText,
          recallBreakdown: recallBreakdownValue,
        },
        create: {
          userId,
          date: entry.date,
          trainingType: 'Descanso',
          caloriesConsumed: totalCaloriesConsumed,
          proteinConsumed: totalProteinConsumed,
          loggingMode,
          adherenceTier,
          proteinTier,
          retrospectiveCalories,
          retrospectiveProtein,
          retrospectiveCaloriesMin: minCalories,
          retrospectiveCaloriesMax: maxCalories,
          recallText: cleanedRecallText,
          recallBreakdown: recallBreakdownValue,
        },
      });
    });

    await prisma.$transaction(operations);

    const savedDates = rawEntries.map((e) => e.date);
    return NextResponse.json({
      success: true,
      savedCount: savedDates.length,
      savedDates,
    });
  } catch (error) {
    console.error('[api/logs/retrospective POST] Erro ao salvar registro retrospectivo:', error);
    return NextResponse.json({ error: 'Erro ao salvar registro retrospectivo.' }, { status: 500 });
  }
}

/**
 * DELETE /api/logs/retrospective?date=YYYY-MM-DD
 * Remove os metadados retrospectivos de uma data e ressincroniza apenas com as refeições pesadas.
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const { searchParams } = new URL(request.url);
    const date = searchParams.get('date');

    if (!date || !isValidCalendarISODate(date)) {
      return NextResponse.json({ error: 'Parâmetro date inválido (YYYY-MM-DD).' }, { status: 400 });
    }

    const existing = await prisma.dailyLog.findUnique({ where: { userId_date: { userId, date } } });
    if (!existing) {
      return NextResponse.json({ success: true });
    }

    await prisma.dailyLog.update({
      where: { userId_date: { userId, date } },
      data: {
        loggingMode: 'tracked',
        adherenceTier: null,
        proteinTier: null,
        retrospectiveCalories: null,
        retrospectiveProtein: null,
        retrospectiveCaloriesMin: null,
        retrospectiveCaloriesMax: null,
        recallText: null,
        recallBreakdown: Prisma.JsonNull,
      },
    });

    await syncDailyLogFromMeals(userId, date);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[api/logs/retrospective DELETE] Erro ao limpar estimativa retrospectiva:', error);
    return NextResponse.json({ error: 'Erro ao remover estimativa retrospectiva.' }, { status: 500 });
  }
}
