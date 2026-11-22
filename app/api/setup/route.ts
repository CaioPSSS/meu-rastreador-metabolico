import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { calculateInitialTarget, normalizeWeeklyRateForGoal } from '@/lib/metabolicAlgo';
import { getLocalISODate } from '@/lib/dateUtils';
import { normalizeAdherenceScaleConfig } from '@/lib/retrospectiveConfig';
import { requireApiAuth } from '@/lib/auth';
import {
  getPrismaErrorCode,
  parseJsonBody,
  setupPatchSchema,
  setupPostSchema,
  zodErrorResponse,
} from '@/lib/validation';

export async function GET(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  try {
    const settings = await prisma.userSettings.findUnique({ where: { id: 'singleton' } });
    return NextResponse.json(settings);
  } catch (error) {
    console.error('[api/setup GET] Erro ao carregar configurações:', error);
    return NextResponse.json({ error: 'Erro ao carregar configurações.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = setupPostSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  const { age, height, weight, gender, activityLevel, goal, weeklyRate } = parsed.data;
  const normalizedRate = normalizeWeeklyRateForGoal(goal, weeklyRate);

  const initialTarget = calculateInitialTarget({
    age,
    height,
    weight,
    gender,
    activityLevel,
    goal,
    weeklyRate: normalizedRate,
  });

  try {
    const existing = await prisma.userSettings.findUnique({ where: { id: 'singleton' } });
    const todayStr = getLocalISODate();

    const [settings] = await prisma.$transaction([
      prisma.userSettings.upsert({
        where: { id: 'singleton' },
        update: {
          age,
          height,
          gender,
          activityLevel,
          goal,
          weeklyRate: normalizedRate,
          previousCalorieTarget: existing?.currentCalorieTarget ?? null,
          currentCalorieTarget: initialTarget,
          lastRecalcAt: new Date(),
          recalcReason: 'initial',
        },
        create: {
          id: 'singleton',
          age,
          height,
          gender,
          activityLevel,
          goal,
          weeklyRate: normalizedRate,
          currentCalorieTarget: initialTarget,
          lastRecalcAt: new Date(),
          recalcReason: 'initial',
        },
      }),
      prisma.dailyLog.upsert({
        where: { date: todayStr },
        update: { weight },
        create: { date: todayStr, weight, trainingType: 'Descanso' },
      }),
    ]);

    return NextResponse.json(settings);
  } catch (error) {
    console.error('[api/setup POST] Erro ao salvar configurações:', error);
    return NextResponse.json({ error: 'Erro ao salvar configurações iniciais.' }, { status: 500 });
  }
}

/**
 * PATCH /api/setup
 * Atualiza a calibração personalizada da escala qualitativa sem alterar metas ou onboarding.
 */
export async function PATCH(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = setupPatchSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  try {
    const normalized = normalizeAdherenceScaleConfig(parsed.data.adherenceScaleConfig);
    const updated = await prisma.userSettings.update({
      where: { id: 'singleton' },
      data: {
        adherenceScaleConfig: normalized as unknown as Prisma.InputJsonValue,
      },
    });

    return NextResponse.json(updated);
  } catch (error) {
    if (getPrismaErrorCode(error) === 'P2025') {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 404 });
    }
    console.error('[api/setup PATCH] Erro ao atualizar calibração da escala:', error);
    return NextResponse.json({ error: 'Erro ao salvar calibração da escala.' }, { status: 500 });
  }
}