import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  createSessionToken,
  normalizeEmail,
  PENDING_SETUP_HASH,
  SESSION_COOKIE_NAME,
  SESSION_DURATION_SECONDS,
  verifyPassword,
  hashUserPassword,
} from '@/lib/auth';
import { needsInitialOwnerSetup } from '@/lib/serverAuth';
import { checkRateLimit } from '@/lib/rateLimit';
import { parseJsonBody, setupOwnerBodySchema, zodErrorResponse } from '@/lib/validation';

export async function POST(request: NextRequest) {
  try {
    const rateLimited = checkRateLimit(request, {
      scope: 'auth:setup-owner',
      maxRequests: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (rateLimited) return rateLimited;

    const canSetup = await needsInitialOwnerSetup();
    if (!canSetup) {
      return NextResponse.json(
        { error: 'A conta principal (Owner) já foi configurada. Faça login normalmente.' },
        { status: 403 },
      );
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = setupOwnerBodySchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const name = parsed.data.name.trim();
    const email = normalizeEmail(parsed.data.email);
    const password = parsed.data.password;
    const serverPassword = parsed.data.serverPassword;

    if (!verifyPassword(serverPassword)) {
      return NextResponse.json(
        { error: 'Senha atual do servidor (APP_PASSWORD) inválida.' },
        { status: 401 },
      );
    }

    const passwordHash = hashUserPassword(password);

    const owner = await prisma.$transaction(async (tx) => {
      const stillNeedsSetup = await tx.appUser.count({
        where: { passwordHash: { not: PENDING_SETUP_HASH } },
      });
      if (stillNeedsSetup > 0) {
        throw new Error('SETUP_ALREADY_COMPLETED');
      }

      const bootstrapUser = await tx.appUser.findFirst({
        where: { passwordHash: PENDING_SETUP_HASH },
        orderBy: { createdAt: 'asc' },
      });

      if (bootstrapUser) {
        return tx.appUser.update({
          where: { id: bootstrapUser.id },
          data: {
            name,
            email,
            passwordHash,
            role: 'owner',
            isActive: true,
          },
          select: { id: true, email: true, name: true, role: true },
        });
      }

      return tx.appUser.create({
        data: {
          name,
          email,
          passwordHash,
          role: 'owner',
          isActive: true,
        },
        select: { id: true, email: true, name: true, role: true },
      });
    });

    const token = createSessionToken({
      id: owner.id,
      email: owner.email,
      role: owner.role,
    });

    const response = NextResponse.json({
      success: true,
      user: owner,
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
    if (err instanceof Error && err.message === 'SETUP_ALREADY_COMPLETED') {
      return NextResponse.json(
        { error: 'A conta principal já foi configurada.' },
        { status: 403 },
      );
    }
    console.error('[api/auth/setup-owner] Erro:', err);
    return NextResponse.json(
      { error: 'Erro interno ao configurar a conta principal.' },
      { status: 500 },
    );
  }
}
