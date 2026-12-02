import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { verifyTrainerToken } from '@/lib/auth';
import { resolveTrainerTargetUser } from '@/lib/serverAuth';
import { isValidCalendarISODate } from '@/lib/dateUtils';
import { isEstimatedLoggingMode, normalizeLoggingMode } from '@/lib/retrospectiveConfig';

export const dynamic = 'force-dynamic';

const MAX_RANGE_DAYS = 90;

export async function GET(request: NextRequest) {
  try {
    if (!verifyTrainerToken(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const userResolution = await resolveTrainerTargetUser(
      request,
      searchParams.get('userEmail'),
    );
    if (!userResolution.ok) {
      return NextResponse.json(userResolution.body, { status: userResolution.status });
    }

    const userId = userResolution.user.id;
    const date = searchParams.get('date');
    const startDate = searchParams.get('startDate');
    const endDate = searchParams.get('endDate');

    const settings = await prisma.userSettings.findUnique({ where: { userId } });

    // Consulta de uma data específica
    if (date) {
      if (!isValidCalendarISODate(date)) {
        return NextResponse.json({ error: 'Parâmetro date inválido (YYYY-MM-DD).' }, { status: 400 });
      }
      const log = await prisma.dailyLog.findUnique({
        where: { userId_date: { userId, date } },
      });
      const loggingMode = log ? normalizeLoggingMode(log.loggingMode) : 'untracked';

      return NextResponse.json({
        success: true,
        schemaVersion: 2,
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
          trainingType: log?.trainingType ?? null,
          caloriesBurned: log?.caloriesBurned ?? null,
          grossCaloriesBurned: log?.grossCaloriesBurned ?? log?.caloriesBurned ?? null,
          netCaloriesBurned: log?.netCaloriesBurned ?? null,
          bmrDeductedCalories: log?.bmrDeductedCalories ?? null,
          loggingMode,
          adherenceTier: log?.adherenceTier ?? null,
          proteinTier: log?.proteinTier ?? null,
          isEstimated: log ? isEstimatedLoggingMode(loggingMode) : false,
        },
      });
    }

    // Consulta de um intervalo de datas (validado e limitado a 90 dias)
    if (startDate && endDate) {
      if (!isValidCalendarISODate(startDate) || !isValidCalendarISODate(endDate)) {
        return NextResponse.json(
          { error: 'Parâmetros startDate e endDate inválidos (YYYY-MM-DD).' },
          { status: 400 },
        );
      }
      if (startDate > endDate) {
        return NextResponse.json(
          { error: 'startDate deve ser menor ou igual a endDate.' },
          { status: 400 },
        );
      }

      const spanDays = Math.round(
        (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000,
      );
      if (spanDays > MAX_RANGE_DAYS) {
        return NextResponse.json(
          { error: `Intervalo máximo permitido é de ${MAX_RANGE_DAYS} dias.` },
          { status: 400 },
        );
      }

      const logs = await prisma.dailyLog.findMany({
        where: {
          userId,
          date: { gte: startDate, lte: endDate },
        },
        orderBy: { date: 'asc' },
        take: MAX_RANGE_DAYS + 1,
      });

      return NextResponse.json({
        success: true,
        schemaVersion: 2,
        items: logs.map((l) => {
          const loggingMode = normalizeLoggingMode(l.loggingMode);
          return {
            date: l.date,
            caloriesConsumed: l.caloriesConsumed,
            proteinConsumed: l.proteinConsumed,
            carbsConsumed: l.carbsConsumed,
            fatConsumed: l.fatConsumed,
            currentCalorieTarget: settings?.currentCalorieTarget ?? null,
            dietGoal: settings?.goal ?? null,
            weight: l.weight,
            sleepHours: l.sleepHours,
            stressLevel: l.stressLevel,
            trainingType: l.trainingType,
            caloriesBurned: l.caloriesBurned,
            grossCaloriesBurned: l.grossCaloriesBurned ?? l.caloriesBurned,
            netCaloriesBurned: l.netCaloriesBurned,
            bmrDeductedCalories: l.bmrDeductedCalories,
            loggingMode,
            adherenceTier: l.adherenceTier ?? null,
            proteinTier: l.proteinTier ?? null,
            isEstimated: isEstimatedLoggingMode(loggingMode),
          };
        }),
      });
    }

    return NextResponse.json({ error: 'Parâmetro date ou startDate/endDate obrigatório' }, { status: 400 });
  } catch (error) {
    console.error('[API Trainer Nutrition] Falha ao consultar nutrição:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
