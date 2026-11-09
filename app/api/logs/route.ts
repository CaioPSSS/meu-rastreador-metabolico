import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateInsights, recalculateAdaptiveTarget, shouldRecalculate } from '@/lib/metabolicAlgo';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { isRecentLocalISODate } from '@/lib/dateUtils';

function parseOptionalNumber(val: unknown): number | null | undefined {
  if (val === undefined) return undefined;
  if (val === null || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

export async function GET() {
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

export async function POST(request: Request) {
  try {
    const body = await request.json();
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
    } = body;

    if (!date || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return NextResponse.json({ error: 'Data inválida (formato esperado: YYYY-MM-DD).' }, { status: 400 });
    }

    // Validação server-side de Dia Livre: máximo 1 nos últimos 7 dias corridos
    if (trainingType === 'Livre') {
      const targetMs = new Date(`${date}T12:00:00Z`).getTime();
      const windowStart = new Date(targetMs - 6 * 86_400_000).toISOString().slice(0, 10);
      const windowEnd = new Date(targetMs + 6 * 86_400_000).toISOString().slice(0, 10);
      const existingFreeDays = await prisma.dailyLog.count({
        where: {
          trainingType: 'Livre',
          date: {
            gte: windowStart,
            lte: windowEnd,
            not: date,
          },
        },
      });

      if (existingFreeDays >= 1) {
        return NextResponse.json(
          { error: 'Limite de 1 Dia Livre na janela de 7 dias atingido.' },
          { status: 400 }
        );
      }
    }

    const parsedWeight = parseOptionalNumber(weight);
    const parsedCaloriesBurned = parseOptionalNumber(caloriesBurned);
    const parsedSleepHours = parseOptionalNumber(sleepHours);
    const parsedWaterIntake = parseOptionalNumber(waterIntake);
    const parsedStressLevel = parseOptionalNumber(stressLevel);
    const parsedWaist = parseOptionalNumber(waistCircumference);

    await prisma.dailyLog.upsert({
      where: { date },
      update: {
        weight: parsedWeight,
        caloriesBurned: parsedCaloriesBurned !== undefined && parsedCaloriesBurned !== null ? Math.round(parsedCaloriesBurned) : parsedCaloriesBurned,
        trainingType: trainingType !== undefined ? (trainingType || 'Descanso') : undefined,
        sleepHours: parsedSleepHours,
        waterIntake: parsedWaterIntake,
        stressLevel: parsedStressLevel !== undefined && parsedStressLevel !== null ? Math.round(parsedStressLevel) : parsedStressLevel,
        mood: mood !== undefined ? (mood || null) : undefined,
        waistCircumference: parsedWaist,
      },
      create: {
        date,
        weight: parsedWeight ?? null,
        caloriesBurned: parsedCaloriesBurned != null ? Math.round(parsedCaloriesBurned) : null,
        trainingType: trainingType || 'Descanso',
        sleepHours: parsedSleepHours ?? null,
        waterIntake: parsedWaterIntake ?? null,
        stressLevel: parsedStressLevel != null ? Math.round(parsedStressLevel) : null,
        mood: mood || null,
        waistCircumference: parsedWaist ?? null,
      },
    });

    // Sincroniza calorias e proteínas calculadas a partir das refeições do dia
    await syncDailyLogFromMeals(date);

    const allLogsForCalculation = await prisma.dailyLog.findMany({
      orderBy: { date: 'desc' },
      take: 21,
    });

    const settings = await prisma.userSettings.findMany();

    // Gate semanal: só recalcula a meta se passaram >= 7 dias e há >= 4 pesagens.
    // IMPORTANTE: Só dispara recálculo se o log salvo é de hoje ou ontem no fuso de Brasília.
    if (isRecentLocalISODate(date) && allLogsForCalculation.length >= 14 && settings.length > 0) {
      const gate = shouldRecalculate(settings[0], allLogsForCalculation);

      if (gate.allowed) {
        const newTarget = recalculateAdaptiveTarget(allLogsForCalculation, settings);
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

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[api/logs POST] Erro ao salvar log diário:', error);
    return NextResponse.json({ error: 'Erro ao salvar registro diário.' }, { status: 500 });
  }
}