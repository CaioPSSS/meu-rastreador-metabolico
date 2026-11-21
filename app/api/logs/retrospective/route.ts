import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { EXERCISE_EATBACK_FACTOR, recalculateAdaptiveTarget, shouldRecalculate } from '@/lib/metabolicAlgo';
import { getDaysAgoLocalISODate, isRecentLocalISODate } from '@/lib/dateUtils';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import {
  LoggingMode,
  computeScaleEstimate,
  normalizeAdherenceScaleConfig,
  normalizeAdherenceTier,
  normalizeProteinTier,
} from '@/lib/retrospectiveConfig';

interface RetrospectiveEntryPayload {
  date: string;
  adherenceTier: string;
  proteinTier?: string | null;
  mode?: 'scale' | 'recall' | 'partial';
  estimatedCalories?: number | null;
  estimatedProtein?: number | null;
  minCalories?: number | null;
  maxCalories?: number | null;
  recallText?: string | null;
  recallBreakdown?: unknown;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * POST /api/logs/retrospective
 * Aceita um registro único OU um lote (`entries: [...]`) para preenchimento retrospectivo
 * (escala rápida, recordatório IA ou complemento de dia parcial).
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const rawEntries: RetrospectiveEntryPayload[] = Array.isArray(body.entries)
      ? body.entries
      : [body];

    if (rawEntries.length === 0) {
      return NextResponse.json({ error: 'Nenhum registro informado.' }, { status: 400 });
    }

    if (rawEntries.length > 31) {
      return NextResponse.json({ error: 'Máximo de 31 dias por envio em lote.' }, { status: 400 });
    }

    const settings = await prisma.userSettings.findUnique({ where: { id: 'singleton' } });
    if (!settings) {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 400 });
    }

    const scaleConfig = normalizeAdherenceScaleConfig(settings.adherenceScaleConfig);
    const fourteenDaysAgo = getDaysAgoLocalISODate(14);

    // Baseline proteico e peso mais recente para estimativas por escala pura
    const recentExactLogs = await prisma.dailyLog.findMany({
      where: {
        date: { gte: fourteenDaysAgo },
        loggingMode: 'tracked',
      },
      orderBy: { date: 'desc' },
    });

    const proteinSamples = recentExactLogs
      .map((l) => l.proteinConsumed)
      .filter((p): p is number => p !== null && p > 0);
    const baselineProteinG =
      proteinSamples.length > 0
        ? Math.round(proteinSamples.reduce((s, v) => s + v, 0) / proteinSamples.length)
        : null;
    const latestWeightKg = recentExactLogs.find((l) => l.weight !== null)?.weight ?? null;

    const savedDates: string[] = [];
    let touchedRecentDate = false;

    for (const entry of rawEntries) {
      if (!entry.date || typeof entry.date !== 'string' || !ISO_DATE_RE.test(entry.date)) {
        return NextResponse.json(
          { error: `Data inválida: ${String(entry.date)}` },
          { status: 400 },
        );
      }

      const adherenceTier = normalizeAdherenceTier(entry.adherenceTier);
      if (!adherenceTier) {
        return NextResponse.json(
          { error: `Nível de aderência inválido para ${entry.date}.` },
          { status: 400 },
        );
      }

      const proteinTier = normalizeProteinTier(entry.proteinTier);
      const [existingLog, existingMeals] = await Promise.all([
        prisma.dailyLog.findUnique({ where: { date: entry.date } }),
        prisma.meal.findMany({
          where: { date: entry.date },
          include: { items: true },
        }),
      ]);

      let trackedCalories = 0;
      let trackedProtein = 0;
      let hasTrackedItems = false;

      for (const meal of existingMeals) {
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
        caloriesBurned: existingLog?.caloriesBurned ?? null,
        eatbackFactor: EXERCISE_EATBACK_FACTOR,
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

      let loggingMode: LoggingMode;
      if (isPartialMode) {
        loggingMode = 'partial_completed';
      } else if (entry.mode === 'recall' || hasRecallText) {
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
        // Se usuário veio da IA ou informou parcela restante explicitamente, soma com o já pesado.
        // Se veio apenas da escala rápida de dia inteiro, a parcela restante é max(0, escalaTotal - jáPesado).
        if (hasExplicitCalories) {
          retrospectiveCalories = Math.max(0, Math.round(entry.estimatedCalories as number));
        } else {
          retrospectiveCalories = Math.max(0, scaleFallback.estimatedCalories - roundedTrackedCal);
        }

        if (hasExplicitProtein) {
          retrospectiveProtein = Math.max(0, Math.round(entry.estimatedProtein as number));
        } else {
          retrospectiveProtein = Math.max(0, scaleFallback.estimatedProtein - roundedTrackedProt);
        }

        totalCaloriesConsumed = roundedTrackedCal + retrospectiveCalories;
        totalProteinConsumed = roundedTrackedProt + retrospectiveProtein;

        const minRemaining =
          typeof entry.minCalories === 'number' && Number.isFinite(entry.minCalories)
            ? Math.max(0, Math.round(entry.minCalories))
            : Math.max(0, Math.round(retrospectiveCalories * 0.85));
        const maxRemaining =
          typeof entry.maxCalories === 'number' && Number.isFinite(entry.maxCalories)
            ? Math.max(retrospectiveCalories, Math.round(entry.maxCalories))
            : Math.round(retrospectiveCalories * 1.15);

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

        minCalories =
          typeof entry.minCalories === 'number' && Number.isFinite(entry.minCalories)
            ? Math.max(0, Math.round(entry.minCalories))
            : scaleFallback.minCalories;
        maxCalories =
          typeof entry.maxCalories === 'number' && Number.isFinite(entry.maxCalories)
            ? Math.max(retrospectiveCalories, Math.round(entry.maxCalories))
            : scaleFallback.maxCalories;
      }

      const cleanedRecallText = hasRecallText ? entry.recallText!.trim() : null;
      const recallBreakdownValue =
        entry.recallBreakdown !== undefined && entry.recallBreakdown !== null
          ? (entry.recallBreakdown as Prisma.InputJsonValue)
          : Prisma.JsonNull;

      await prisma.dailyLog.upsert({
        where: { date: entry.date },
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

      savedDates.push(entry.date);
      if (isRecentLocalISODate(entry.date)) {
        touchedRecentDate = true;
      }
    }

    // Se algum dia recente foi salvo, verifica o gate semanal do motor adaptativo
    if (touchedRecentDate) {
      const [allLogs, allSettings] = await Promise.all([
        prisma.dailyLog.findMany({ orderBy: { date: 'desc' }, take: 21 }),
        prisma.userSettings.findMany(),
      ]);

      if (allLogs.length >= 14 && allSettings.length > 0) {
        const gate = shouldRecalculate(allSettings[0], allLogs);
        if (gate.allowed) {
          const newTarget = recalculateAdaptiveTarget(allLogs, allSettings);
          await prisma.userSettings.update({
            where: { id: 'singleton' },
            data: {
              currentCalorieTarget: newTarget,
              previousCalorieTarget: allSettings[0].currentCalorieTarget,
              lastRecalcAt: new Date(),
              recalcReason: gate.reason,
            },
          });
        }
      }
    }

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
  try {
    const { searchParams } = new URL(request.url);
    const date = searchParams.get('date');

    if (!date || !ISO_DATE_RE.test(date)) {
      return NextResponse.json({ error: 'Parâmetro date inválido (YYYY-MM-DD).' }, { status: 400 });
    }

    const existing = await prisma.dailyLog.findUnique({ where: { date } });
    if (!existing) {
      return NextResponse.json({ success: true });
    }

    await prisma.dailyLog.update({
      where: { date },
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

    await syncDailyLogFromMeals(date);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[api/logs/retrospective DELETE] Erro ao limpar estimativa retrospectiva:', error);
    return NextResponse.json({ error: 'Erro ao remover estimativa retrospectiva.' }, { status: 500 });
  }
}
