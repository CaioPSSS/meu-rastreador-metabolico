import { prisma } from './prisma';
import { isRecentLocalISODate } from './dateUtils';
import { recalculateAdaptiveTarget, shouldRecalculate } from './metabolicAlgo';

/**
 * Recalcula o somatório de calorias e proteínas de todas as refeições de uma data,
 * sincroniza no DailyLog correspondente e verifica o gate semanal do motor adaptativo.
 */
export async function syncDailyLogFromMeals(date: string): Promise<{ totalCalories: number; totalProtein: number }> {
  const meals = await prisma.meal.findMany({
    where: { date },
    include: { items: true },
  });

  let totalCalories = 0;
  let totalProtein = 0;
  let hasItems = false;

  for (const meal of meals) {
    if (meal.items.length > 0) hasItems = true;
    for (const item of meal.items) {
      totalCalories += item.calories || 0;
      totalProtein += item.protein || 0;
    }
  }

  const roundedCalories = hasItems ? Math.round(totalCalories) : null;
  const roundedProtein = hasItems ? Math.round(totalProtein) : null;

  // Upsert no DailyLog preservando outros campos (peso, sono, água, etc.)
  await prisma.dailyLog.upsert({
    where: { date },
    update: {
      caloriesConsumed: roundedCalories,
      proteinConsumed: roundedProtein,
    },
    create: {
      date,
      caloriesConsumed: roundedCalories,
      proteinConsumed: roundedProtein,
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
    totalCalories: roundedCalories ?? 0,
    totalProtein: roundedProtein ?? 0,
  };
}
