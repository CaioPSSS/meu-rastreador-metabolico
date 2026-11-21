import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { calculateInitialTarget } from '@/lib/metabolicAlgo';
import { getLocalISODate } from '@/lib/dateUtils';
import { normalizeAdherenceScaleConfig } from '@/lib/retrospectiveConfig';

export async function GET() {
  const settings = await prisma.userSettings.findUnique({ where: { id: 'singleton' } });
  return NextResponse.json(settings);
}

export async function POST(request: Request) {
  const body = await request.json();
  const { age, height, weight, gender, activityLevel, goal, weeklyRate } = body;

  const initialTarget = calculateInitialTarget({
    age: Number(age),
    height: Number(height),
    weight: Number(weight),
    gender,
    activityLevel: Number(activityLevel),
    goal,
    weeklyRate: Number(weeklyRate),
  });

  const settings = await prisma.userSettings.upsert({
    where: { id: 'singleton' },
    update: {
      age: Number(age),
      height: Number(height),
      gender,
      activityLevel: Number(activityLevel),
      goal,
      weeklyRate: Number(weeklyRate),
      currentCalorieTarget: initialTarget,
      lastRecalcAt: new Date(),
      recalcReason: 'initial',
    },
    create: {
      id: 'singleton',
      age: Number(age),
      height: Number(height),
      gender,
      activityLevel: Number(activityLevel),
      goal,
      weeklyRate: Number(weeklyRate),
      currentCalorieTarget: initialTarget,
      lastRecalcAt: new Date(),
      recalcReason: 'initial',
    },
  });

  const todayStr = getLocalISODate();
  await prisma.dailyLog.upsert({
    where: { date: todayStr },
    update: { weight: Number(weight) },
    create: { date: todayStr, weight: Number(weight), trainingType: 'Descanso' },
  });

  return NextResponse.json(settings);
}

/**
 * PATCH /api/setup
 * Atualiza a calibração personalizada da escala qualitativa sem alterar metas ou onboarding.
 */
export async function PATCH(request: Request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== 'object' || !body.adherenceScaleConfig) {
      return NextResponse.json({ error: 'Configuração adherenceScaleConfig obrigatória.' }, { status: 400 });
    }

    const normalized = normalizeAdherenceScaleConfig(body.adherenceScaleConfig);
    const updated = await prisma.userSettings.update({
      where: { id: 'singleton' },
      data: {
        adherenceScaleConfig: normalized as unknown as Prisma.InputJsonValue,
      },
    });

    return NextResponse.json(updated);
  } catch (error) {
    console.error('[api/setup PATCH] Erro ao atualizar calibração da escala:', error);
    return NextResponse.json({ error: 'Erro ao salvar calibração da escala.' }, { status: 500 });
  }
}
                                                                              