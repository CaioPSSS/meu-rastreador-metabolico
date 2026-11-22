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

    const { date, caloriesBurned, sleepHours, bodyWeightKg, stressLevel } = parsed.data;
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

    // 2. Upsert no DailyLog preservando registros existentes
    await prisma.dailyLog.upsert({
      where: { date },
      update: {
        ...(roundedCaloriesBurned !== undefined ? { caloriesBurned: roundedCaloriesBurned } : {}),
        ...(trainingType !== undefined ? { trainingType } : {}),
        ...(sleepHours !== undefined ? { sleepHours } : {}),
        ...(bodyWeightKg !== undefined ? { weight: bodyWeightKg } : {}),
        ...(roundedStressLevel !== undefined ? { stressLevel: roundedStressLevel } : {}),
      },
      create: {
        date,
        caloriesBurned: roundedCaloriesBurned ?? null,
        trainingType: trainingType || 'Descanso',
        sleepHours: sleepHours ?? null,
        weight: bodyWeightKg ?? null,
        stressLevel: roundedStressLevel ?? null,
      },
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
      nutrition: {
        date,
        caloriesConsumed: log?.caloriesConsumed ?? null,
        proteinConsumed: log?.proteinConsumed ?? null,
        currentCalorieTarget: settings?.currentCalorieTarget ?? null,
        dietGoal: settings?.goal ?? null,
        weight: log?.weight ?? null,
        sleepHours: log?.sleepHours ?? null,
        stressLevel: log?.stressLevel ?? null,
        trainingType: log?.trainingType ?? null,
        caloriesBurned: log?.caloriesBurned ?? null,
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
