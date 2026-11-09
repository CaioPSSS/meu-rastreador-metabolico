import { NextRequest, NextResponse } from 'next/server';
import { verifyTrainerToken } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (!verifyTrainerToken(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  return NextResponse.json({
    status: 'connected',
    app: 'Meu Rastreador Metabólico',
    timestamp: new Date().toISOString(),
  });
}
