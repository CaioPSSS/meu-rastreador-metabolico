import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { normalizeLoggingMode } from './retrospectiveConfig';

/**
 * Recalcula o somatório de calorias e macros (proteína, carbo, gordura) de todas as refeições
 * de uma data dentro de uma transação atômica e sincroniza no DailyLog correspondente.
 *
 * Garantias implementadas (Ondas 1 e 2):
 * - Portão Semanal Único (AUD-P0-04): NUNCA altera UserSettings.currentCalorieTarget nem lastRecalcAt.
 * - Transacional (AUD-P1-04): leitura + agregação + upsert atômicos.
 * - Sem wipe silencioso (AUD-P1-04): ao adicionar refeições num dia que estava retrospectivo,
 *   converte suavemente para `partial_completed` descontando o pesado da parcela estimada restante
 *   (conservando energia total e metadados). Só converte para `tracked` quando o pesado cobre o dia.
 * - Epistemologia Foto IA (AUD-P1-03): se >50% das calorias pesadas vieram de `source === 'vision_ai'`,
 *   marca `loggingMode = 'vision_estimated'` (peso de confiabilidade 0.70 em vez de 1.0).
 * - Sincroniza `carbsConsumed` e `fatConsumed` no DailyLog (AUD-P1-24).
 */
export async function syncDailyLogFromMeals(
  userId: string,
  date: string,
): Promise<{ totalCalories: number; totalProtein: number; totalCarbs: number; totalFat: number }> {
  return prisma.$transaction(async (tx) => {
    const [meals, existingLog] = await Promise.all([
      tx.meal.findMany({
        where: { userId, date },
        include: { items: true },
      }),
      tx.dailyLog.findUnique({ where: { userId_date: { userId, date } } }),
    ]);

    let trackedCalories = 0;
    let trackedProtein = 0;
    let trackedCarbs = 0;
    let trackedFat = 0;
    let visionCalories = 0;
    let hasItems = false;

    for (const meal of meals) {
      if (meal.items.length > 0) hasItems = true;
      for (const item of meal.items) {
        const cal = item.calories || 0;
        trackedCalories += cal;
        trackedProtein += item.protein || 0;
        trackedCarbs += item.carbs || 0;
        trackedFat += item.fat || 0;
        if (item.source === 'vision_ai') {
          visionCalories += cal;
        }
      }
    }

    const roundedTrackedCalories = hasItems ? Math.round(trackedCalories) : null;
    const roundedTrackedProtein = hasItems ? Math.round(trackedProtein) : null;
    const roundedTrackedCarbs = hasItems ? Math.round(trackedCarbs) : null;
    const roundedTrackedFat = hasItems ? Math.round(trackedFat) : null;

    const mostlyVisionAi =
      hasItems && trackedCalories > 0 && visionCalories / trackedCalories > 0.5;
    const trackedMode = mostlyVisionAi ? 'vision_estimated' : 'tracked';

    const existingMode = normalizeLoggingMode(existingLog?.loggingMode);

    let finalCalories: number | null = roundedTrackedCalories;
    let finalProtein: number | null = roundedTrackedProtein;
    let finalCarbs: number | null = roundedTrackedCarbs;
    let finalFat: number | null = roundedTrackedFat;
    let nextLoggingMode = existingMode;
    let nextRetroCalories: number | null | undefined = undefined;
    let nextMinCalories: number | null | undefined = undefined;
    let nextMaxCalories: number | null | undefined = undefined;
    let clearRetrospective = false;

    if (existingMode === 'partial_completed' && existingLog) {
      const retroCal = existingLog.retrospectiveCalories ?? 0;
      const retroProt = existingLog.retrospectiveProtein ?? 0;
      finalCalories = (roundedTrackedCalories ?? 0) + retroCal;
      finalProtein = (roundedTrackedProtein ?? 0) + retroProt;

      const trackedBase = roundedTrackedCalories ?? 0;
      nextMinCalories = trackedBase + Math.max(0, Math.round(retroCal * 0.85));
      nextMaxCalories = trackedBase + Math.round(retroCal * 1.15);

      if (!hasItems) {
        nextLoggingMode = existingLog.recallText ? 'retrospective_recall' : 'retrospective_scale';
      }
    } else if (
      (existingMode === 'retrospective_scale' || existingMode === 'retrospective_recall') &&
      existingLog
    ) {
      if (!hasItems) {
        finalCalories = existingLog.retrospectiveCalories ?? existingLog.caloriesConsumed ?? null;
        finalProtein = existingLog.retrospectiveProtein ?? existingLog.proteinConsumed ?? null;
        finalCarbs = existingLog.carbsConsumed ?? null;
        finalFat = existingLog.fatConsumed ?? null;
      } else {
        // Transição não-destrutiva: preserva o restante retrospectivo sem contagem dupla
        const priorRetroCal = existingLog.retrospectiveCalories ?? existingLog.caloriesConsumed ?? 0;
        const remainingRetroCal = Math.max(0, priorRetroCal - (roundedTrackedCalories ?? 0));
        if (remainingRetroCal > 100) {
          nextLoggingMode = 'partial_completed';
          nextRetroCalories = remainingRetroCal;
          finalCalories = (roundedTrackedCalories ?? 0) + remainingRetroCal;
          finalProtein = Math.max(
            roundedTrackedProtein ?? 0,
            existingLog.retrospectiveProtein ?? existingLog.proteinConsumed ?? 0,
          );
          nextMinCalories = (roundedTrackedCalories ?? 0) + Math.round(remainingRetroCal * 0.85);
          nextMaxCalories = (roundedTrackedCalories ?? 0) + Math.round(remainingRetroCal * 1.15);
        } else {
          // Os itens pesados já cobriram (ou superaram) toda a estimativa retrospectiva
          nextLoggingMode = trackedMode;
          clearRetrospective = true;
        }
      }
    } else {
      nextLoggingMode = hasItems ? trackedMode : 'tracked';
    }

    await tx.dailyLog.upsert({
      where: { userId_date: { userId, date } },
      update: {
        caloriesConsumed: finalCalories,
        proteinConsumed: finalProtein,
        carbsConsumed: finalCarbs,
        fatConsumed: finalFat,
        loggingMode: nextLoggingMode,
        ...(nextRetroCalories !== undefined ? { retrospectiveCalories: nextRetroCalories } : {}),
        ...(nextMinCalories !== undefined ? { retrospectiveCaloriesMin: nextMinCalories } : {}),
        ...(nextMaxCalories !== undefined ? { retrospectiveCaloriesMax: nextMaxCalories } : {}),
        ...(clearRetrospective
          ? {
              adherenceTier: null,
              proteinTier: null,
              retrospectiveCalories: null,
              retrospectiveProtein: null,
              retrospectiveCaloriesMin: null,
              retrospectiveCaloriesMax: null,
              recallText: null,
              recallBreakdown: Prisma.JsonNull,
            }
          : {}),
      },
      create: {
        userId,
        date,
        caloriesConsumed: finalCalories,
        proteinConsumed: finalProtein,
        carbsConsumed: finalCarbs,
        fatConsumed: finalFat,
        loggingMode: nextLoggingMode,
        trainingType: 'Descanso',
      },
    });

    return {
      totalCalories: finalCalories ?? 0,
      totalProtein: finalProtein ?? 0,
      totalCarbs: finalCarbs ?? 0,
      totalFat: finalFat ?? 0,
    };
  });
}
