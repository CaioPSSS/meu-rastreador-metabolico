import { NextRequest, NextResponse } from 'next/server';
import {
  createSessionToken,
  isAuthConfigured,
  SESSION_COOKIE_NAME,
  SESSION_DURATION_SECONDS,
  verifyPassword,
} from '@/lib/auth';
import { loginBodySchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

// Rate limiting em memória por IP (máx. 10 falhas a cada 15 min) com limpeza de expirados
const failedAttempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_TRACKED_IPS = 500;

function pruneExpired(now: number) {
  if (failedAttempts.size <= MAX_TRACKED_IPS) return;
  for (const [key, entry] of failedAttempts.entries()) {
    if (entry.resetAt <= now) {
      failedAttempts.delete(key);
    }
  }
}

export async function POST(request: NextRequest) {
  try {
    if (!isAuthConfigured()) {
      return NextResponse.json(
        { error: 'Autenticação não configurada no servidor.' },
        { status: 503 },
      );
    }

    const ip =
      request.headers.get('x-real-ip')?.trim() ||
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      'unknown';

    const now = Date.now();
    pruneExpired(now);

    const record = failedAttempts.get(ip);
    if (record && record.resetAt > now && record.count >= MAX_ATTEMPTS) {
      const retryAfterSec = Math.max(1, Math.ceil((record.resetAt - now) / 1000));
      return NextResponse.json(
        { error: 'Muitas tentativas incorretas. Aguarde alguns minutos e tente novamente.' },
        {
          status: 429,
          headers: { 'Retry-After': String(retryAfterSec) },
        },
      );
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = loginBodySchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    if (!verifyPassword(parsed.data.password)) {
      const currentCount = record && record.resetAt > now ? record.count + 1 : 1;
      failedAttempts.set(ip, { count: currentCount, resetAt: now + WINDOW_MS });
      return NextResponse.json(
        { error: 'Credencial de acesso inválida.' },
        { status: 401 },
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
      { status: 500 },
    );
  }
}
