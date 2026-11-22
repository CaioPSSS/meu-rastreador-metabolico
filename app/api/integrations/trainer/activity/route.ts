import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { verifyTrainerToken } from '@/lib/auth';
import { isEstimatedLoggingMode, normalizeLoggingMode } from '@/lib/retrospectiveConfig';
import { parseJsonBody, trainerActivityPostSchema, zodErrorResponse } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    // 1. Validação de segurança estrita via Bearer ECOSYSTEM_SYNC_SECRET
    if (!verifyTrainerToken(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = trainerActivityPostSchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const {
      date,
      caloriesBurned,
      workoutTitle,
      durationMinutes,
      durationMin,
      sessionRpe,
      sleepHours,
      bodyWeightKg,
      stressLevel,
    } = parsed.data;

    let trainingType = parsed.data.trainingType;
    if (trainingType === 'Cross-Training') {
      trainingType = 'Híbrido';
    }

    const roundedCaloriesBurned =
      caloriesBurned !== undefined && caloriesBurned !== null
        ? Math.round(caloriesBurned)
        : caloriesBurned;
    const roundedStressLevel =
      stressLevel !== undefined && stressLevel !== null
        ? Math.round(stressLevel)
        : stressLevel;
    const resolvedDuration =
      durationMin !== undefined && durationMin !== null
        ? Math.round(durationMin)
        : durationMinutes !== undefined && durationMinutes !== null
          ? Math.round(durationMinutes)
          : null;

    // 2. Persiste sessão individual em WorkoutSession e agrega múltiplos treinos no mesmo dia (AUD-P1-23)
    const { aggregatedCaloriesBurned, aggregatedTrainingType, sessionsCount } =
      await prisma.$transaction(async (tx) => {
        if (roundedCaloriesBurned !== undefined && roundedCaloriesBurned !== null && roundedCaloriesBurned > 0) {
          await tx.workoutSession.create({
            data: {
              date,
              trainingType: trainingType || 'Musculação',
              workoutTitle: workoutTitle || null,
              caloriesBurned: roundedCaloriesBurned,
              durationMin: resolvedDuration,
              sessionRpe: sessionRpe ?? null,
              source: 'trainer_webhook',
            },
          });
        }

        const daySessions = await tx.workoutSession.findMany({
          where: { date },
          orderBy: { createdAt: 'asc' },
        });

        let totalBurned = roundedCaloriesBurned;
        let resolvedType = trainingType;

        if (daySessions.length > 0) {
          totalBurned = daySessions.reduce((sum, s) => sum + s.caloriesBurned, 0);
          const distinctTypes = new Set(daySessions.map((s) => s.trainingType));
          resolvedType = distinctTypes.size > 1 ? 'Híbrido' : daySessions[0].trainingType;
        }

        await tx.dailyLog.upsert({
          where: { date },
          update: {
            ...(totalBurned !== undefined ? { caloriesBurned: totalBurned } : {}),
            ...(resolvedType !== undefined ? { trainingType: resolvedType } : {}),
            ...(sleepHours !== undefined ? { sleepHours } : {}),
            ...(bodyWeightKg !== undefined ? { weight: bodyWeightKg } : {}),
            ...(roundedStressLevel !== undefined ? { stressLevel: roundedStressLevel } : {}),
          },
          create: {
            date,
            caloriesBurned: totalBurned ?? null,
            trainingType: resolvedType || 'Descanso',
            sleepHours: sleepHours ?? null,
            weight: bodyWeightKg ?? null,
            stressLevel: roundedStressLevel ?? null,
          },
        });

        return {
          aggregatedCaloriesBurned: totalBurned ?? null,
          aggregatedTrainingType: resolvedType ?? null,
          sessionsCount: daySessions.length,
        };
      });

    // 3. Sincroniza nutrição do dia (sem disparar recálculo de meta — Portão Semanal Único)
    await syncDailyLogFromMeals(date);

    // 4. Busca o estado nutricional consolidado para retornar ao Personal-Trainer
    const [log, settings] = await Promise.all([
      prisma.dailyLog.findUnique({ where: { date } }),
      prisma.userSettings.findFirst({ where: { id: 'singleton' } }),
    ]);

    const loggingMode = log ? normalizeLoggingMode(log.loggingMode) : 'untracked';

    return NextResponse.json({
      success: true,
      date,
      sessionsCount,
      nutrition: {
        date,
        caloriesConsumed: log?.caloriesConsumed ?? null,
        proteinConsumed: log?.proteinConsumed ?? null,
        carbsConsumed: log?.carbsConsumed ?? null,
        fatConsumed: log?.fatConsumed ?? null,
        currentCalorieTarget: settings?.currentCalorieTarget ?? null,
        dietGoal: settings?.goal ?? null,
        weight: log?.weight ?? null,
        sleepHours: log?.sleepHours ?? null,
        stressLevel: log?.stressLevel ?? null,
        trainingType: log?.trainingType ?? aggregatedTrainingType,
        caloriesBurned: log?.caloriesBurned ?? aggregatedCaloriesBurned,
        loggingMode,
        adherenceTier: log?.adherenceTier ?? null,
        proteinTier: log?.proteinTier ?? null,
        isEstimated: log ? isEstimatedLoggingMode(loggingMode) : false,
      },
    });
  } catch (error) {
    console.error('[API Trainer Activity] Falha ao processar atividade física recebida:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
