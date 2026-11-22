import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateInsights } from '@/lib/metabolicAlgo';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { requireApiAuth } from '@/lib/auth';
import { dailyLogPostSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

export async function GET(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  try {
    const logs = await prisma.dailyLog.findMany({
      orderBy: { date: 'desc' },
      take: 30,
    });

    const settings = await prisma.userSettings.findMany();
    const insights = generateInsights(logs, settings);

    return NextResponse.json({ logs, insights });
  } catch (error) {
    console.error('[api/logs GET] Erro ao buscar logs:', error);
    return NextResponse.json({ error: 'Erro ao carregar registros diários.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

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

    await prisma.dailyLog.upsert({
      where: { date },
      update: {
        ...(weight !== undefined ? { weight } : {}),
        ...(roundedCaloriesBurned !== undefined ? { caloriesBurned: roundedCaloriesBurned } : {}),
        ...(trainingType !== undefined ? { trainingType } : {}),
        ...(sleepHours !== undefined ? { sleepHours } : {}),
        ...(roundedWaterIntake !== undefined ? { waterIntake: roundedWaterIntake } : {}),
        ...(roundedStressLevel !== undefined ? { stressLevel: roundedStressLevel } : {}),
        ...(mood !== undefined ? { mood } : {}),
        ...(waistCircumference !== undefined ? { waistCircumference } : {}),
      },
      create: {
        date,
        weight: weight ?? null,
        caloriesBurned: roundedCaloriesBurned ?? null,
        trainingType: trainingType ?? 'Descanso',
        sleepHours: sleepHours ?? null,
        waterIntake: roundedWaterIntake ?? null,
        stressLevel: roundedStressLevel ?? null,
        mood: mood ?? null,
        waistCircumference: waistCircumference ?? null,
      },
    });

    // Sincroniza calorias e proteínas das refeições (sem disparar recálculo de meta — Portão Semanal Único)
    await syncDailyLogFromMeals(date);

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[api/logs POST] Erro ao salvar log diário:', error);
    return NextResponse.json({ error: 'Erro ao salvar registro diário.' }, { status: 500 });
  }
}