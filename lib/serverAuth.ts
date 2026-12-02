import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import type { AppUser, PrismaClient } from '@prisma/client';
import { prisma } from './prisma';
import {
  extractStrictBearerToken,
  normalizeEmail,
  parseSessionToken,
  PENDING_SETUP_HASH,
  SESSION_COOKIE_NAME,
  verifyPassword,
} from './auth';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'member';
}

export type TrainerUserResolution =
  | { ok: true; user: AuthenticatedUser }
  | {
      ok: false;
      status: 404;
      body: { error: 'USER_NOT_FOUND'; message: string };
    };

export async function needsInitialOwnerSetup(db: PrismaClient = prisma): Promise<boolean> {
  const configuredCount = await db.appUser.count({
    where: {
      passwordHash: { not: PENDING_SETUP_HASH },
    },
  });
  return configuredCount === 0;
}

/**
 * Obtém o usuário ativo autenticado a partir do cookie mt_session (ou Bearer APP_PASSWORD para Owner).
 */
export async function getAuthenticatedUser(
  request?: NextRequest,
  db: PrismaClient = prisma
): Promise<AuthenticatedUser | null> {
  let token: string | undefined;
  if (request) {
    token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  } else {
    const { cookies } = await import('next/headers');
    const cookieStore = await cookies();
    token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  }

  const payload = parseSessionToken(token);
  if (payload) {
    const user = await db.appUser.findUnique({
      where: { id: payload.userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        isActive: true,
        passwordHash: true,
      },
    });

    if (!user || !user.isActive || user.passwordHash === PENDING_SETUP_HASH) {
      return null;
    }

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    };
  }

  // Suporte administrativo a Bearer APP_PASSWORD (resolve para o Owner ativo)
  if (request) {
    const bearer = extractStrictBearerToken(request);
    if (bearer && verifyPassword(bearer)) {
      const owner = await db.appUser.findFirst({
        where: {
          role: 'owner',
          isActive: true,
          passwordHash: { not: PENDING_SETUP_HASH },
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true, email: true, name: true, role: true },
      });
      return owner ?? null;
    }
  }

  return null;
}

export async function requireAuthenticatedUser(
  request: NextRequest,
  db: PrismaClient = prisma
): Promise<{ ok: true; user: AuthenticatedUser } | { ok: false; response: NextResponse }> {
  const user = await getAuthenticatedUser(request, db);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Não autorizado. Faça login para continuar.' },
        { status: 401 }
      ),
    };
  }
  return { ok: true, user };
}

export function extractTrainerEmail(
  headers: { get(name: string): string | null },
  fallbackEmail?: string | null
): string | null {
  const headerEmail = headers.get('x-user-email');
  if (headerEmail && headerEmail.trim().length > 0) {
    return normalizeEmail(headerEmail);
  }
  if (fallbackEmail && fallbackEmail.trim().length > 0) {
    return normalizeEmail(fallbackEmail);
  }
  return null;
}

export interface TrainerUserLookupStore {
  appUser: {
    findUnique(args: {
      where: { email: string };
    }): Promise<Pick<AppUser, 'id' | 'email' | 'name' | 'role' | 'isActive' | 'passwordHash'> | null>;
    findFirst(args: {
      where: { role: 'owner'; isActive: boolean };
      orderBy: { createdAt: 'asc' };
    }): Promise<Pick<AppUser, 'id' | 'email' | 'name' | 'role' | 'isActive' | 'passwordHash'> | null>;
  };
}

/**
 * Resolve o usuário alvo das chamadas de integração do Personal Trainer.
 * - Se userEmail / x-user-email foi informado e não existe AppUser ativo -> HTTP 404 USER_NOT_FOUND (NUNCA cai no owner).
 * - Apenas se userEmail estiver ausente (chamada legada antiga), faz fallback para o owner.
 */
export async function resolveTrainerTargetUser(
  request: { headers: { get(name: string): string | null } },
  explicitEmail?: string | null,
  db: TrainerUserLookupStore = prisma
): Promise<TrainerUserResolution> {
  const email = extractTrainerEmail(request.headers, explicitEmail);

  if (email) {
    const user = await db.appUser.findUnique({
      where: { email },
    });

    if (!user || !user.isActive || user.passwordHash === PENDING_SETUP_HASH) {
      return {
        ok: false,
        status: 404,
        body: {
          error: 'USER_NOT_FOUND',
          message: 'Usuário não cadastrado no Rastreador Metabólico.',
        },
      };
    }

    return {
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    };
  }

  const owner = await db.appUser.findFirst({
    where: {
      role: 'owner',
      isActive: true,
    },
    orderBy: { createdAt: 'asc' },
  });

  if (!owner) {
    return {
      ok: false,
      status: 404,
      body: {
        error: 'USER_NOT_FOUND',
        message: 'Usuário não cadastrado no Rastreador Metabólico.',
      },
    };
  }

  return {
    ok: true,
    user: {
      id: owner.id,
      email: owner.email,
      name: owner.name,
      role: owner.role,
    },
  };
}
