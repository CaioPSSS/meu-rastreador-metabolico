import { NextRequest, NextResponse } from 'next/server';
import { verifyTrainerToken } from '@/lib/auth';
import { prisma } from '@/lib/prisma';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!verifyTrainerToken(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    // Verifica conectividade real com o PostgreSQL (AUD-P3-06)
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({
      status: 'connected',
      database: 'ok',
      app: 'Meu Rastreador Metabólico',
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
