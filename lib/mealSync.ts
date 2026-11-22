import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { normalizeLoggingMode } from './retrospectiveConfig';

/**
 * Recalcula o somatório de calorias e proteínas de todas as refeições de uma data
 * e sincroniza no DailyLog correspondente respeitando o loggingMode (pesado, parcial
 * completado ou retrospectivo puro).
 *
 * NOTA ARQUITETURAL (Portão Semanal Único — AUD-P0-04):
 * Esta função NÃO recalcula UserSettings.currentCalorieTarget nem atualiza lastRecalcAt.
 * A autoridade de ajuste de meta pertence exclusivamente ao ciclo semanal (Cron / Árbitro).
 */
export async function syncDailyLogFromMeals(
  date: string,
): Promise<{ totalCalories: number; totalProtein: number }> {
  const [meals, existingLog] = await Promise.all([
    prisma.meal.findMany({
      where: { date },
      include: { items: true },
    }),
    prisma.dailyLog.findUnique({ where: { date } }),
  ]);

  let trackedCalories = 0;
  let trackedProtein = 0;
  let hasItems = false;

  for (const meal of meals) {
    if (meal.items.length > 0) hasItems = true;
    for (const item of meal.items) {
      trackedCalories += item.calories || 0;
      trackedProtein += item.protein || 0;
    }
  }

  const roundedTrackedCalories = hasItems ? Math.round(trackedCalories) : null;
  const roundedTrackedProtein = hasItems ? Math.round(trackedProtein) : null;

  const existingMode = normalizeLoggingMode(existingLog?.loggingMode);

  let finalCalories: number | null = roundedTrackedCalories;
  let finalProtein: number | null = roundedTrackedProtein;
  let nextLoggingMode = existingMode;
  let nextMinCalories: number | null | undefined = undefined;
  let nextMaxCalories: number | null | undefined = undefined;
  let clearRetrospective = false;

  if (existingMode === 'partial_completed' && existingLog) {
    // Dia parcial completado: soma o que foi pesado com a parcela estimada restante
    const retroCal = existingLog.retrospectiveCalories ?? 0;
    const retroProt = existingLog.retrospectiveProtein ?? 0;
    finalCalories = (roundedTrackedCalories ?? 0) + retroCal;
    finalProtein = (roundedTrackedProtein ?? 0) + retroProt;

    // Atualiza faixa min/max de forma consistente com a parcela pesada atual
    const trackedBase = roundedTrackedCalories ?? 0;
    nextMinCalories = trackedBase + Math.max(0, Math.round(retroCal * 0.85));
    nextMaxCalories = trackedBase + Math.round(retroCal * 1.15);

    // Se todos os itens pesados foram removidos, o dia passa a ser retrospectivo puro
    if (!hasItems) {
      nextLoggingMode = existingLog.recallText ? 'retrospective_recall' : 'retrospective_scale';
    }
  } else if (
    (existingMode === 'retrospective_scale' || existingMode === 'retrospective_recall') &&
    existingLog
  ) {
    if (!hasItems) {
      // Preserva a estimativa retrospectiva intacta quando não há itens pesados
      finalCalories = existingLog.retrospectiveCalories ?? existingLog.caloriesConsumed ?? null;
      finalProtein = existingLog.retrospectiveProtein ?? existingLog.proteinConsumed ?? null;
    } else {
      // Usuário passou a lançar refeições pesadas nesse dia → converte para tracked para evitar contagem dupla
      nextLoggingMode = 'tracked';
      clearRetrospective = true;
    }
  } else {
    nextLoggingMode = 'tracked';
  }

  // Upsert no DailyLog preservando outros campos (peso, sono, água, etc.)
  await prisma.dailyLog.upsert({
    where: { date },
    update: {
      caloriesConsumed: finalCalories,
      proteinConsumed: finalProtein,
      loggingMode: nextLoggingMode,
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
      date,
      caloriesConsumed: finalCalories,
      proteinConsumed: finalProtein,
      loggingMode: nextLoggingMode,
      trainingType: 'Descanso',
    },
  });

  return {
    totalCalories: finalCalories ?? 0,
    totalProtein: finalProtein ?? 0,
  };
}
