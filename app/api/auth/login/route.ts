import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  createSessionToken,
  isAuthConfigured,
  normalizeEmail,
  PENDING_SETUP_HASH,
  SESSION_COOKIE_NAME,
  SESSION_DURATION_SECONDS,
  verifyUserPassword,
} from '@/lib/auth';
import { needsInitialOwnerSetup } from '@/lib/serverAuth';
import { loginBodySchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';
import { checkRateLimit } from '@/lib/rateLimit';

export async function POST(request: NextRequest) {
  try {
    if (!isAuthConfigured()) {
      return NextResponse.json(
        { error: 'Autenticação não configurada no servidor.' },
        { status: 503 },
      );
    }

    const rateLimited = checkRateLimit(request, {
      scope: 'auth:login',
      maxRequests: 15,
      windowMs: 15 * 60 * 1000,
    });
    if (rateLimited) return rateLimited;

    const needsSetup = await needsInitialOwnerSetup();
    if (needsSetup) {
      return NextResponse.json(
        {
          error: 'NEEDS_OWNER_SETUP',
          needsInitialSetup: true,
          message: 'Configure sua conta principal (Owner) com e-mail e senha pessoal para acessar.',
        },
        { status: 409 },
      );
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = loginBodySchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const email = normalizeEmail(parsed.data.email);
    const password = parsed.data.password;

    const user = await prisma.appUser.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        passwordHash: true,
      },
    });

    if (!user || user.passwordHash === PENDING_SETUP_HASH || !verifyUserPassword(password, user.passwordHash)) {
      return NextResponse.json(
        { error: 'E-mail ou senha inválidos.' },
        { status: 401 },
      );
    }

    if (!user.isActive) {
      return NextResponse.json(
        { error: 'Esta conta está desativada. Contate o administrador.' },
        { status: 403 },
      );
    }

    const token = createSessionToken({
      id: user.id,
      email: user.email,
      role: user.role,
    });

    const response = NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    });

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
