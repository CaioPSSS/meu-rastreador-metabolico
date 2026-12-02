import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import {
  calculateInitialTarget,
  clampPrescribedTarget,
  getPrescribedTargetBounds,
  normalizeWeeklyRateForGoal,
} from '@/lib/metabolicAlgo';
import { getLocalISODate } from '@/lib/dateUtils';
import { normalizeAdherenceScaleConfig } from '@/lib/retrospectiveConfig';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import {
  getPrismaErrorCode,
  parseJsonBody,
  setupPatchSchema,
  setupPostSchema,
  zodErrorResponse,
} from '@/lib/validation';

export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { searchParams } = new URL(request.url);
  const includeHistory = searchParams.get('includeHistory') === '1';

  try {
    const settings = await prisma.userSettings.findUnique({ where: { userId } });
    if (!settings) {
      return NextResponse.json(null);
    }

    if (includeHistory) {
      const targetHistory = await prisma.targetHistory.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 30,
      });
      return NextResponse.json({ ...settings, targetHistory });
    }

    return NextResponse.json(settings);
  } catch (error) {
    console.error('[api/setup GET] Erro ao carregar configurações:', error);
    return NextResponse.json({ error: 'Erro ao carregar configurações.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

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
    const existing = await prisma.userSettings.findUnique({ where: { userId } });
    const todayStr = getLocalISODate();
    const prevTarget = existing?.currentCalorieTarget ?? null;

    const [settings] = await prisma.$transaction([
      prisma.userSettings.upsert({
        where: { userId },
        update: {
          age,
          height,
          gender,
          activityLevel,
          goal,
          weeklyRate: normalizedRate,
          previousCalorieTarget: prevTarget,
          currentCalorieTarget: initialTarget,
          lastRecalcAt: new Date(),
          recalcReason: 'initial',
        },
        create: {
          userId,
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
        where: { userId_date: { userId, date: todayStr } },
        update: { weight },
        create: { userId, date: todayStr, weight, trainingType: 'Descanso' },
      }),
      prisma.targetHistory.create({
        data: {
          userId,
          previousTarget: prevTarget,
          newTarget: initialTarget,
          delta: prevTarget !== null ? initialTarget - prevTarget : 0,
          reason: 'initial',
          goal,
          weeklyRate: normalizedRate,
          reasoning: 'Configuração inicial / onboarding',
        },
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
 * Atualiza calibração da escala qualitativa E/OU perfil, fase (loss/maintenance/gain),
 * ritmo semanal ou meta calórica manual (AUD-P1-24), registrando TargetHistory.
 */
export async function PATCH(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = setupPatchSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  try {
    const existing = await prisma.userSettings.findUnique({ where: { userId } });
    if (!existing) {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 404 });
    }

    const d = parsed.data;
    const nextAge = d.age ?? existing.age;
    const nextHeight = d.height ?? existing.height;
    const nextGender = d.gender ?? existing.gender;
    const nextActivityLevel = d.activityLevel ?? existing.activityLevel;
    const nextGoal = d.goal ?? existing.goal;
    const rawNextRate = d.weeklyRate ?? existing.weeklyRate;
    const nextWeeklyRate = normalizeWeeklyRateForGoal(nextGoal, rawNextRate);

    const updateData: Prisma.UserSettingsUpdateInput = {};

    if (d.adherenceScaleConfig !== undefined) {
      const normalized = normalizeAdherenceScaleConfig(d.adherenceScaleConfig);
      updateData.adherenceScaleConfig = normalized as unknown as Prisma.InputJsonValue;
    }

    if (d.age !== undefined) updateData.age = nextAge;
    if (d.height !== undefined) updateData.height = nextHeight;
    if (d.gender !== undefined) updateData.gender = nextGender;
    if (d.activityLevel !== undefined) updateData.activityLevel = nextActivityLevel;
    if (d.goal !== undefined || d.weeklyRate !== undefined) {
      updateData.goal = nextGoal;
      updateData.weeklyRate = nextWeeklyRate;
    }

    const latestWeightLog = await prisma.dailyLog.findFirst({
      where: { userId, weight: { not: null } },
      orderBy: { date: 'desc' },
      select: { weight: true },
    });
    const latestWeightKg = latestWeightLog?.weight ?? 75;

    let nextTarget = existing.currentCalorieTarget;
    let targetChanged = false;
    let changeReason = d.recalcReason ?? 'phase_change';

    if (d.currentCalorieTarget !== undefined) {
      const bounds = getPrescribedTargetBounds({
        age: nextAge,
        height: nextHeight,
        gender: nextGender,
        weightKg: latestWeightKg,
      });
      nextTarget = clampPrescribedTarget(d.currentCalorieTarget, bounds);
      targetChanged = nextTarget !== existing.currentCalorieTarget;
      changeReason = d.recalcReason ?? 'manual_override';
    } else if (d.recalculateTarget) {
      nextTarget = calculateInitialTarget({
        age: nextAge,
        height: nextHeight,
        weight: latestWeightKg,
        gender: nextGender,
        activityLevel: nextActivityLevel,
        goal: nextGoal,
        weeklyRate: nextWeeklyRate,
      });
      targetChanged = nextTarget !== existing.currentCalorieTarget;
      changeReason = d.recalcReason ?? 'phase_change';
    }

    const phaseChanged = nextGoal !== existing.goal || nextWeeklyRate !== existing.weeklyRate;

    if (targetChanged) {
      updateData.previousCalorieTarget = existing.currentCalorieTarget;
      updateData.currentCalorieTarget = nextTarget;
      updateData.lastRecalcAt = new Date();
      updateData.recalcReason = changeReason;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.userSettings.update({
        where: { userId },
        data: updateData,
      });

      if (targetChanged || phaseChanged) {
        await tx.targetHistory.create({
          data: {
            userId,
            previousTarget: existing.currentCalorieTarget,
            newTarget: saved.currentCalorieTarget,
            delta: saved.currentCalorieTarget - existing.currentCalorieTarget,
            reason: targetChanged ? changeReason : 'phase_change',
            goal: saved.goal,
            weeklyRate: saved.weeklyRate,
            reasoning: targetChanged
              ? `Atualização de perfil/fase (${saved.goal}, ${saved.weeklyRate} kg/sem)`
              : `Mudança de objetivo/ritmo para ${saved.goal} (${saved.weeklyRate} kg/sem)`,
          },
        });
      }

      return saved;
    });

    return NextResponse.json(updated);
  } catch (error) {
    if (getPrismaErrorCode(error) === 'P2025') {
      return NextResponse.json({ error: 'Configurações do usuário não encontradas.' }, { status: 404 });
    }
    console.error('[api/setup PATCH] Erro ao atualizar configurações:', error);
    return NextResponse.json({ error: 'Erro ao salvar configurações.' }, { status: 500 });
  }
}