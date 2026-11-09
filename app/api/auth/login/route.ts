import { NextRequest, NextResponse } from 'next/server';
import {
  createSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_DURATION_SECONDS,
  verifyPassword,
} from '@/lib/auth';

// Rate limiting simples em memória por IP (máx. 10 falhas a cada 15 min)
const failedAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

export async function POST(request: NextRequest) {
  try {
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'unknown';

    const now = Date.now();
    const record = failedAttempts.get(ip);
    if (record && record.resetAt > now && record.count >= MAX_ATTEMPTS) {
      return NextResponse.json(
        { error: 'Muitas tentativas incorretas. Aguarde alguns minutos e tente novamente.' },
        { status: 429 }
      );
    }

    const body = await request.json();
    const password = typeof body.password === 'string' ? body.password : '';

    if (!verifyPassword(password)) {
      const currentCount = record && record.resetAt > now ? record.count + 1 : 1;
      failedAttempts.set(ip, { count: currentCount, resetAt: now + WINDOW_MS });
      return NextResponse.json(
        { error: 'Credencial de acesso inválida.' },
        { status: 401 }
      );
    }

    failedAttempts.delete(ip);

    const token = createSessionToken();
    const response = NextResponse.json({ success: true });

    response.cookies.set({
      name: SESSION_COOKIE_NAME,
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: SESSION_DURATION_SECONDS,
      path: '/',
    });

    return response;
  } catch (err) {
    console.error('[api/auth/login] Erro:', err);
    return NextResponse.json(
      { error: 'Erro interno ao processar autenticação.' },
      { status: 500 }
    );
  }
}
