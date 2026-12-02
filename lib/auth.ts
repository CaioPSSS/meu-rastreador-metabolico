import crypto from 'crypto';
import { NextResponse, type NextRequest } from 'next/server';

export const SESSION_COOKIE_NAME = 'mt_session';
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 30; // 30 dias
export const PENDING_SETUP_HASH = 'PENDING_INITIAL_SETUP';

const DEV_FALLBACK_PASSWORD = '1234';
const DEV_FALLBACK_TRAINER_SECRET = 'dev_sync_secret_metabolic';
const DEV_FALLBACK_SIGNING_SECRET = 'metabolic-tracker-default-dev-secret-key';

export interface SessionPayload {
  userId: string;
  email: string;
  role: 'owner' | 'member';
  iat: number;
  exp: number;
}

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function getTrimmedEnv(key: string): string {
  const val = process.env[key];
  return val && val.trim().length > 0 ? val.trim() : '';
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email));
}

/**
 * Gera hash seguro com crypto.scrypt + salt aleatório de 16 bytes.
 * Formato: scrypt$<saltHex>$<hashHex>
 */
export function hashUserPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt}$${derivedKey.toString('hex')}`;
}

/**
 * Verifica senha contra hash scrypt armazenado usando crypto.timingSafeEqual.
 */
export function verifyUserPassword(password: string, storedHash: string): boolean {
  if (!password || !storedHash || storedHash === PENDING_SETUP_HASH) {
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }

  const [, salt, keyHex] = parts;
  if (!salt || !keyHex || keyHex.length % 2 !== 0) {
    return false;
  }

  try {
    const keyBuffer = Buffer.from(keyHex, 'hex');
    const derivedKey = crypto.scryptSync(password, salt, keyBuffer.length);
    if (keyBuffer.length !== derivedKey.length) {
      return false;
    }
    return crypto.timingSafeEqual(keyBuffer, derivedKey);
  } catch {
    return false;
  }
}

/**
 * Obtém a senha configurada para o servidor (APP_PASSWORD), usada para autorizar
 * a migração inicial do Owner ou chamadas administrativas legadas.
 */
export function getConfiguredPassword(): string {
  const appPassword = getTrimmedEnv('APP_PASSWORD');
  if (appPassword) return appPassword;

  if (!isProduction()) {
    return DEV_FALLBACK_PASSWORD;
  }

  return '';
}

function getSigningSecret(): string {
  const explicit = getTrimmedEnv('SESSION_SECRET') || getTrimmedEnv('AUTH_SECRET');
  if (explicit) return explicit;

  const appPassword = getTrimmedEnv('APP_PASSWORD');
  if (appPassword) {
    return crypto
      .createHmac('sha256', 'metabolic-tracker:session-signing-v1')
      .update(appPassword)
      .digest('hex');
  }

  if (!isProduction()) {
    return DEV_FALLBACK_SIGNING_SECRET;
  }

  return '';
}

export function safeCompare(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function extractStrictBearerToken(request: NextRequest): string {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return '';
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match ? match[1] : '';
}

export function verifyPassword(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;

  const expected = getConfiguredPassword();
  if (!expected) return false;

  return safeCompare(trimmed, expected);
}

export function isAuthConfigured(): boolean {
  return Boolean(getSigningSecret());
}

/**
 * Cria um token de sessão stateless assinado com HMAC-SHA256 vinculado ao userId.
 */
export function createSessionToken(user: {
  id: string;
  email: string;
  role: 'owner' | 'member';
}): string {
  const secret = getSigningSecret();
  if (!secret) {
    throw new Error('Autenticação não configurada no servidor (defina APP_PASSWORD ou SESSION_SECRET).');
  }

  const now = Math.floor(Date.now() / 1000);
  const exp = now + SESSION_DURATION_SECONDS;
  const payloadObj: SessionPayload = {
    userId: user.id,
    email: normalizeEmail(user.email),
    role: user.role,
    iat: now,
    exp,
  };
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

/**
 * Valida o token de sessão stateless exigindo obrigatoriamente userId válido
 * (invalida automaticamente cookies legados sem userId).
 */
export function parseSessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token) return null;
  const secret = getSigningSecret();
  if (!secret) return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, signature] = parts;
  if (!payload || !signature) return null;

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');

  if (!safeCompare(signature, expectedSignature)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      userId?: unknown;
      email?: unknown;
      role?: unknown;
      iat?: unknown;
      exp?: unknown;
    };

    if (typeof decoded.userId !== 'string' || decoded.userId.trim().length === 0) {
      return null;
    }
    if (typeof decoded.email !== 'string' || decoded.email.trim().length === 0) {
      return null;
    }
    if (decoded.role !== 'owner' && decoded.role !== 'member') {
      return null;
    }
    if (typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) {
      return null;
    }

    const now = Math.floor(Date.now() / 1000);
    if (decoded.exp <= now || decoded.exp > now + SESSION_DURATION_SECONDS + 300) {
      return null;
    }

    return {
      userId: decoded.userId,
      email: decoded.email,
      role: decoded.role,
      iat: typeof decoded.iat === 'number' ? decoded.iat : now,
      exp: decoded.exp,
    };
  } catch {
    return null;
  }
}

export function verifySessionToken(token: string | undefined | null): boolean {
  return parseSessionToken(token) !== null;
}

export function isRequestAuthenticated(request: NextRequest): boolean {
  if (!isAuthConfigured()) {
    return false;
  }

  const cookieToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (verifySessionToken(cookieToken)) {
    return true;
  }

  const bearerToken = extractStrictBearerToken(request);
  if (bearerToken && verifyPassword(bearerToken)) {
    return true;
  }

  return false;
}

export function requireApiAuth(request: NextRequest): NextResponse | null {
  if (!isRequestAuthenticated(request)) {
    return NextResponse.json(
      { error: 'Não autorizado. Faça login para continuar.' },
      { status: 401 },
    );
  }
  return null;
}

export function verifyCronToken(request: NextRequest): boolean {
  const expected = getTrimmedEnv('CRON_SECRET');
  if (!expected) return false;

  const provided = extractStrictBearerToken(request);
  if (!provided) return false;

  return safeCompare(provided, expected);
}

/**
 * Valida o token Bearer para rotas de integração do ecossistema (Personal Trainer).
 * Prioriza ECOSYSTEM_SYNC_SECRET com fallback para APP_PASSWORD / CRON_SECRET conforme Contrato Sync v2.
 */
export function verifyTrainerToken(request: NextRequest): boolean {
  const provided = extractStrictBearerToken(request);
  if (!provided) return false;

  const allowedSecrets = [
    getTrimmedEnv('ECOSYSTEM_SYNC_SECRET'),
    getTrimmedEnv('APP_PASSWORD'),
    getTrimmedEnv('CRON_SECRET'),
    ...(!isProduction() ? [DEV_FALLBACK_TRAINER_SECRET] : []),
  ].filter(Boolean);

  if (allowedSecrets.length === 0) return false;

  return allowedSecrets.some((secret) => safeCompare(provided, secret));
}
