import { NextResponse } from 'next/server';
import { needsInitialOwnerSetup } from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const needsSetup = await needsInitialOwnerSetup();
    return NextResponse.json({ needsInitialSetup: needsSetup });
  } catch (err) {
    console.error('[api/auth/status] Erro:', err);
    return NextResponse.json(
      { error: 'Erro ao verificar status de inicialização.' },
      { status: 500 }
    );
  }
}
