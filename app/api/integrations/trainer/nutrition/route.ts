import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyTrainerToken } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    if (!verifyTrainerToken(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const date = searchParams.get('date');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    const settings = await prisma.userSettings.findFirst({ where: { id: 'singleton' } });

    // Consulta de uma data específica
    if (date) {
      const log = await prisma.dailyLog.findUnique({ where: { date } });
      return NextResponse.json({
        success: true,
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
        },
      });
    }

    // Consulta de um intervalo de datas
    if (startDate && endDate) {
      const logs = await prisma.dailyLog.findMany({
        where: {
          date: { gte: startDate, lte: endDate },
        },
        orderBy: { date: 'asc' },
      });

      return NextResponse.json({
        success: true,
        items: logs.map((l) => ({
          date: l.date,
          caloriesConsumed: l.caloriesConsumed,
          proteinConsumed: l.proteinConsumed,
          currentCalorieTarget: settings?.currentCalorieTarget ?? null,
          dietGoal: settings?.goal ?? null,
          weight: l.weight,
          sleepHours: l.sleepHours,
          stressLevel: l.stressLevel,
          trainingType: l.trainingType,
          caloriesBurned: l.caloriesBurned,
        })),
      });
    }

    return NextResponse.json({ error: 'Parâmetro date ou startDate/endDate obrigatório' }, { status: 400 });
  } catch (error) {
    console.error('[API Trainer Nutrition] Falha ao consultar nutrição:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
