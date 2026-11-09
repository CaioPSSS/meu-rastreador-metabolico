import crypto from 'crypto';
import type { NextRequest } from 'next/server';

export const SESSION_COOKIE_NAME = 'mt_session';
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 30; // 30 dias

/**
 * Obtém a senha/PIN configurada para acesso ao sistema.
 * Prioriza APP_PASSWORD, com fallback para ECOSYSTEM_SYNC_SECRET ou CRON_SECRET.
 * Em ambiente de desenvolvimento local sem variáveis, usa '1234'.
 */
export function getConfiguredPassword(): string {
  const envPass =
    process.env.APP_PASSWORD ||
    process.env.ECOSYSTEM_SYNC_SECRET ||
    process.env.CRON_SECRET;

  if (envPass && envPass.trim().length > 0) {
    return envPass.trim();
  }

  if (process.env.NODE_ENV !== 'production') {
    return '1234';
  }

  return '';
}

function getSigningSecret(): string {
  return (
    process.env.SESSION_SECRET ||
    process.env.CRON_SECRET ||
    process.env.ECOSYSTEM_SYNC_SECRET ||
    process.env.APP_PASSWORD ||
    'metabolic-tracker-default-dev-secret-key'
  );
}

/**
 * Comparação em tempo constante para evitar ataques de timing.
 */
export function safeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Executa comparação dummy do mesmo tamanho para manter tempo constante
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifica se a senha ou token informado pelo usuário é válido.
 */
export function verifyPassword(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;

  const validPasswords = [
    process.env.APP_PASSWORD,
    process.env.ECOSYSTEM_SYNC_SECRET,
    process.env.CRON_SECRET,
    ...(process.env.NODE_ENV !== 'production' ? ['1234'] : []),
  ]
    .filter((v): v is string => Boolean(v && v.trim().length > 0))
    .map((v) => v.trim());

  if (validPasswords.length === 0) {
    // Se nenhuma variável de senha foi configurada no ambiente de produção,
    // não bloquear o usuário até que ele defina APP_PASSWORD.
    return false;
  }

  return validPasswords.some((valid) => safeCompare(trimmed, valid));
}

/**
 * Indica se o ambiente possui alguma credencial de proteção configurada.
 */
export function isAuthConfigured(): boolean {
  return Boolean(getConfiguredPassword());
}

/**
 * Cria um token de sessão stateless assinado com HMAC-SHA256.
 */
export function createSessionToken(): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DURATION_SECONDS;
  const payload = Buffer.from(JSON.stringify({ role: 'owner', exp })).toString('base64url');
  const signature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

/**
 * Valida o token de sessão stateless e verifica a expiração.
 */
export function verifySessionToken(token: string | undefined | null): boolean {
  if (!token || !token.includes('.')) return false;
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return false;

  const expectedSignature = crypto
    .createHmac('sha256', getSigningSecret())
    .update(payload)
    .digest('base64url');

  if (!safeCompare(signature, expectedSignature)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      exp?: number;
    };
    if (typeof decoded.exp !== 'number') return false;
    return decoded.exp > Math.floor(Date.now() / 1000);
  } catch {
    return false;
  }
}

/**
 * Verifica se uma requisição possui sessão válida via Cookie ou Bearer Token.
 */
export function isRequestAuthenticated(request: NextRequest): boolean {
  // Se nenhuma credencial estiver configurada no servidor, permite acesso
  if (!isAuthConfigured()) return true;

  const cookieToken = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (verifySessionToken(cookieToken)) {
    return true;
  }

  const authHeader = request.headers.get('authorization');
  if (authHeader) {
    const bearerToken = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (bearerToken && verifyPassword(bearerToken)) {
      return true;
    }
  }

  return false;
}

/**
 * Valida o token Bearer para rotas de integração do ecossistema (Personal Trainer).
 * Remove o segredo hardcoded de desenvolvimento em produção.
 */
export function verifyTrainerToken(request: NextRequest): boolean {
  const authHeader = request.headers.get('authorization');
  const token = authHeader?.replace(/^Bearer\s+/i, '').trim();
  if (!token) return false;

  const allowedTokens = [
    process.env.ECOSYSTEM_SYNC_SECRET,
    process.env.CRON_SECRET,
    process.env.APP_PASSWORD,
    ...(process.env.NODE_ENV !== 'production' ? ['dev_sync_secret_metabolic'] : []),
  ]
    .filter((v): v is string => Boolean(v && v.trim().length > 0))
    .map((v) => v.trim());

  return allowedTokens.some((allowed) => safeCompare(token, allowed));
}
