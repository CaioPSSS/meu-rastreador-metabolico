import { PrismaClient } from '@prisma/client';

function getIsoDaysAgo(days, refDate = new Date()) {
  const d = new Date(refDate);
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function main() {
  const hasDbEnv = Boolean(process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_PRISMA_URL);
  if (!hasDbEnv) {
    console.error('[repair-workout-calories] Defina POSTGRES_PRISMA_URL ou POSTGRES_URL_NON_POOLING.');
    process.exit(1);
  }

  const endDate = process.argv[2] || '2026-11-28';
  const startDate = process.argv[3] || getIsoDaysAgo(14, new Date(`${endDate}T12:00:00Z`));
  const prisma = new PrismaClient();

  try {
    // 1. Limpa duplicatas empilhadas legadas (pré-v2, grossCaloriesBurned: null) de WorkoutSession
    const sessions = await prisma.workoutSession.findMany({
      where: {
        source: 'trainer_webhook',
        grossCaloriesBurned: null,
        date: { gte: startDate, lte: endDate },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });

    const seenKeys = new Set();
    let sessionsDeleted = 0;

    for (const s of sessions) {
      const key = `${s.userId}::${s.date}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        await prisma.$transaction([
          prisma.workoutSession.update({
            where: { id: s.id },
            data: { grossCaloriesBurned: s.caloriesBurned },
          }),
          prisma.dailyLog.updateMany({
            where: { userId: s.userId, date: s.date },
            data: {
              caloriesBurned: s.caloriesBurned,
              grossCaloriesBurned: s.caloriesBurned,
              trainingType: s.trainingType,
            },
          }),
        ]);
      } else {
        await prisma.workoutSession.delete({ where: { id: s.id } });
        sessionsDeleted++;
      }
    }

    // 2. Zera calorias residuais em dias marcados como Descanso
    const restReset = await prisma.dailyLog.updateMany({
      where: {
        date: { gte: startDate, lte: endDate },
        trainingType: 'Descanso',
        caloriesBurned: { gt: 0 },
      },
      data: {
        caloriesBurned: 0,
        grossCaloriesBurned: 0,
        netCaloriesBurned: 0,
        bmrDeductedCalories: 0,
        workoutTitle: null,
        workoutDurationMin: null,
        workoutSessionRpe: null,
      },
    });

    console.log(
      JSON.stringify(
        {
          success: true,
          window: { startDate, endDate },
          duplicateWebhookSessionsDeleted: sessionsDeleted,
          restDaysZeroed: restReset.count,
        },
        null,
        2
      )
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('[repair-workout-calories] Falha:', err);
  process.exit(1);
});
