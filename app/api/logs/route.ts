import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateInsights } from '@/lib/metabolicAlgo';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { dailyLogPostSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const [logs, settings] = await Promise.all([
      prisma.dailyLog.findMany({
        where: { userId },
        orderBy: { date: 'desc' },
        take: 90,
      }),
      prisma.userSettings.findUnique({ where: { userId } }),
    ]);

    const insights = generateInsights(logs, settings ? [settings] : []);

    return NextResponse.json({ logs, insights });
  } catch (error) {
    console.error('[api/logs GET] Erro ao buscar logs:', error);
    return NextResponse.json({ error: 'Erro ao carregar registros diários.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = dailyLogPostSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  const {
    date,
    weight,
    caloriesBurned,
    trainingType,
    sleepHours,
    waterIntake,
    stressLevel,
    mood,
    waistCircumference,
  } = parsed.data;

  try {
    const roundedCaloriesBurned =
      caloriesBurned !== undefined && caloriesBurned !== null
        ? Math.round(caloriesBurned)
        : caloriesBurned;
    const roundedWaterIntake =
      waterIntake !== undefined && waterIntake !== null
        ? Math.round(waterIntake)
        : waterIntake;
    const roundedStressLevel =
      stressLevel !== undefined && stressLevel !== null
        ? Math.round(stressLevel)
        : stressLevel;

    // Preserva os metadados Sync v2 (netCaloriesBurned / workoutSource) se o formulário diário
    // reenviar o mesmo gasto que já veio do Personal Trainer ao atualizar apenas peso/água/sono.
    const existing = await prisma.dailyLog.findUnique({
      where: { userId_date: { userId, date } },
      select: { caloriesBurned: true, workoutSource: true },
    });

    const isCaloriesManuallyChanged =
      roundedCaloriesBurned !== undefined &&
      roundedCaloriesBurned !== (existing?.caloriesBurned ?? null);

    const workoutOverrideFields = isCaloriesManuallyChanged
      ? {
          caloriesBurned: roundedCaloriesBurned,
          grossCaloriesBurned: roundedCaloriesBurned,
          netCaloriesBurned: null,
          bmrDeductedCalories: null,
          workoutSource: 'manual',
          workoutSyncVersion: 1,
        }
      : roundedCaloriesBurned !== undefined
        ? { caloriesBurned: roundedCaloriesBurned }
        : {};

    await prisma.dailyLog.upsert({
      where: { userId_date: { userId, date } },
      update: {
        ...(weight !== undefined ? { weight } : {}),
        ...workoutOverrideFields,
        ...(trainingType !== undefined ? { trainingType } : {}),
        ...(sleepHours !== undefined ? { sleepHours } : {}),
        ...(roundedWaterIntake !== undefined ? { waterIntake: roundedWaterIntake } : {}),
        ...(roundedStressLevel !== undefined ? { stressLevel: roundedStressLevel } : {}),
        ...(mood !== undefined ? { mood } : {}),
        ...(waistCircumference !== undefined ? { waistCircumference } : {}),
      },
      create: {
        userId,
        date,
        weight: weight ?? null,
        caloriesBurned: roundedCaloriesBurned ?? null,
        grossCaloriesBurned: roundedCaloriesBurned ?? null,
        workoutSource: roundedCaloriesBurned ? 'manual' : null,
        trainingType: trainingType ?? 'Descanso',
        sleepHours: sleepHours ?? null,
        waterIntake: roundedWaterIntake ?? null,
        stressLevel: roundedStressLevel ?? null,
        mood: mood ?? null,
        waistCircumference: waistCircumference ?? null,
      },
    });

    // Sincroniza calorias e proteínas das refeições (sem disparar recálculo de meta — Portão Semanal Único)
    await syncDailyLogFromMeals(userId, date);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[api/logs POST] Erro ao salvar log diário:', error);
    return NextResponse.json({ error: 'Erro ao salvar registro diário.' }, { status: 500 });
  }
}
