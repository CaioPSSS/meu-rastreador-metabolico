import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { getLocalISODate } from '@/lib/dateUtils';

export const dynamic = 'force-dynamic';

/**
 * Protege células CSV contra CSV Formula Injection (=, +, -, @, \t, \r) e escapa aspas/vírgulas.
 */
function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * GET /api/export?format=json|csv
 * Exportação portátil de dados metabólicos (AUD-P1-24 / LGPD portabilidade).
 */
export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { searchParams } = new URL(request.url);
  const format = searchParams.get('format') === 'csv' ? 'csv' : 'json';
  const today = getLocalISODate();

  try {
    const [settings, logs, targetHistory, workoutSessions, reports] = await Promise.all([
      prisma.userSettings.findUnique({ where: { userId } }),
      prisma.dailyLog.findMany({ where: { userId }, orderBy: { date: 'desc' } }),
      prisma.targetHistory.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } }),
      prisma.workoutSession.findMany({ where: { userId }, orderBy: { date: 'desc' } }),
      prisma.aiReport.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 52 }),
    ]);

    if (format === 'csv') {
      const headers = [
        'date',
        'weight_kg',
        'calories_consumed',
        'protein_g',
        'carbs_g',
        'fat_g',
        'calories_burned',
        'gross_calories_burned',
        'net_calories_burned',
        'training_type',
        'sleep_hours',
        'water_ml',
        'stress_level',
        'mood',
        'waist_cm',
        'logging_mode',
        'adherence_tier',
        'retro_min_kcal',
        'retro_max_kcal',
      ];

      const rows = logs.map((l) =>
        [
          l.date,
          l.weight,
          l.caloriesConsumed,
          l.proteinConsumed,
          l.carbsConsumed,
          l.fatConsumed,
          l.caloriesBurned,
          l.grossCaloriesBurned ?? l.caloriesBurned,
          l.netCaloriesBurned,
          l.trainingType,
          l.sleepHours,
          l.waterIntake,
          l.stressLevel,
          l.mood,
          l.waistCircumference,
          l.loggingMode,
          l.adherenceTier,
          l.retrospectiveCaloriesMin,
          l.retrospectiveCaloriesMax,
        ]
          .map(escapeCsvCell)
          .join(','),
      );

      const csv = [headers.join(','), ...rows].join('\n');
      return new NextResponse(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="metabolic-tracker-${today}.csv"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    const payload = {
      exportedAt: new Date().toISOString(),
      version: '2.0',
      settings,
      dailyLogs: logs,
      targetHistory,
      workoutSessions,
      aiReports: reports,
    };

    return new NextResponse(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="metabolic-tracker-${today}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    console.error('[api/export GET] Erro ao exportar dados:', err);
    return NextResponse.json({ error: 'Erro ao exportar dados.' }, { status: 500 });
  }
}
