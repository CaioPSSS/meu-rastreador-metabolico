import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { isRecentLocalISODate } from './dateUtils';
import { recalculateAdaptiveTarget, shouldRecalculate } from './metabolicAlgo';
import { normalizeLoggingMode } from './retrospectiveConfig';

/**
 * Recalcula o somatório de calorias e proteínas de todas as refeições de uma data,
 * sincroniza no DailyLog correspondente respeitando o loggingMode (pesado, parcial
 * completado ou retrospectivo puro) e verifica o gate semanal do motor adaptativo.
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
  let clearRetrospective = false;

  if (existingMode === 'partial_completed' && existingLog) {
    // Dia parcial completado: soma o que foi pesado com a parcela estimada restante
    const retroCal = existingLog.retrospectiveCalories ?? 0;
    const retroProt = existingLog.retrospectiveProtein ?? 0;
    finalCalories = (roundedTrackedCalories ?? 0) + retroCal;
    finalProtein = (roundedTrackedProtein ?? 0) + retroProt;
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

  // Se o dia sincronizado é hoje ou ontem, verifica se o gate semanal permite recalcular a meta
  if (isRecentLocalISODate(date)) {
    const [allLogs, settings] = await Promise.all([
      prisma.dailyLog.findMany({ orderBy: { date: 'desc' }, take: 21 }),
      prisma.userSettings.findMany(),
    ]);

    if (allLogs.length >= 14 && settings.length > 0) {
      const gate = shouldRecalculate(settings[0], allLogs);
      if (gate.allowed) {
        const newTarget = recalculateAdaptiveTarget(allLogs, settings);
        await prisma.userSettings.update({
          where: { id: 'singleton' },
          data: {
            currentCalorieTarget: newTarget,
            previousCalorieTarget: settings[0].currentCalorieTarget,
            lastRecalcAt: new Date(),
            recalcReason: gate.reason,
          },
        });
      }
    }
  }

  return {
    totalCalories: finalCalories ?? 0,
    totalProtein: finalProtein ?? 0,
  };
}
