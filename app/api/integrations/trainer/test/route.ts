import { NextRequest, NextResponse } from 'next/server';
import { verifyTrainerToken } from '@/lib/auth';
import { extractTrainerEmail, resolveTrainerTargetUser } from '@/lib/serverAuth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!verifyTrainerToken(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // Verifica conectividade real com o PostgreSQL (AUD-P3-06)
    await prisma.$queryRaw`SELECT 1`;

    const { searchParams } = new URL(request.url);
    const queryEmail = searchParams.get('userEmail');
    const hasExplicitEmail = Boolean(extractTrainerEmail(request.headers, queryEmail));

    const userResolution = await resolveTrainerTargetUser(request, queryEmail);
    if (!userResolution.ok && hasExplicitEmail) {
      return NextResponse.json(userResolution.body, { status: userResolution.status });
    }

    return NextResponse.json({
      status: 'connected',
      database: 'ok',
      app: 'Meu Rastreador Metabólico',
      schemaVersion: 2,
      syncMode: 'replace_daily_total',
      user: userResolution.ok
        ? {
            id: userResolution.user.id,
            email: userResolution.user.email,
            name: userResolution.user.name,
            role: userResolution.user.role,
          }
        : null,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[API Trainer Test] Banco indisponível:', err);
    return NextResponse.json(
      {
        status: 'degraded',
        database: 'error',
        app: 'Meu Rastreador Metabólico',
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
