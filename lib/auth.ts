import crypto from 'crypto';
import { NextResponse, type NextRequest } from 'next/server';

export const SESSION_COOKIE_NAME = 'mt_session';
export const SESSION_DURATION_SECONDS = 60 * 60 * 24 * 30; // 30 dias

const DEV_FALLBACK_PASSWORD = '1234';
const DEV_FALLBACK_TRAINER_SECRET = 'dev_sync_secret_metabolic';
const DEV_FALLBACK_SIGNING_SECRET = 'metabolic-tracker-default-dev-secret-key';

function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

function getTrimmedEnv(key: string): string {
  const val = process.env[key];
  return val && val.trim().length > 0 ? val.trim() : '';
}

/**
 * Obtém a senha/PIN configurada exclusivamente para acesso web do usuário.
 * Isolada de CRON_SECRET e ECOSYSTEM_SYNC_SECRET (sem bleed cross-domain).
 * Em desenvolvimento local sem APP_PASSWORD, utiliza '1234'.
 * Em produção sem APP_PASSWORD, retorna string vazia (fail-closed).
 */
export function getConfiguredPassword(): string {
  const appPassword = getTrimmedEnv('APP_PASSWORD');
  if (appPassword) return appPassword;

  if (!isProduction()) {
    return DEV_FALLBACK_PASSWORD;
  }

  return '';
}

/**
 * Obtém o segredo de assinatura HMAC-SHA256 das sessões.
 * Aceita SESSION_SECRET ou AUTH_SECRET (alias documentado).
 * Em produção, NUNCA utiliza chave hardcoded de desenvolvimento: se não houver
 * SESSION_SECRET/AUTH_SECRET explícito, deriva com separação de domínio a partir
 * de APP_PASSWORD; se nada estiver configurado, retorna vazio (fail-closed).
 */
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

/**
 * Comparação em tempo constante imune a ataques de timing e vazamento de tamanho:
 * compara o hash SHA-256 de ambas as strings (sempre 32 bytes).
 */
export function safeCompare(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Extrai estritamente o token de um cabeçalho "Authorization: Bearer <token>".
 */
function extractStrictBearerToken(request: NextRequest): string {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return '';
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match ? match[1] : '';
}

/**
 * Verifica se a senha informada pelo usuário corresponde à APP_PASSWORD configurada.
 */
export function verifyPassword(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed) return false;

  const expected = getConfiguredPassword();
  if (!expected) return false;

  return safeCompare(trimmed, expected);
}

/**
 * Indica se o ambiente possui autenticação web configurada (e segredo de assinatura disponível).
 */
export function isAuthConfigured(): boolean {
  return Boolean(getConfiguredPassword() && getSigningSecret());
}

/**
 * Cria um token de sessão stateless assinado com HMAC-SHA256.
 * Lança erro em produção se não houver segredo de assinatura configurado.
 */
export function createSessionToken(): string {
  const secret = getSigningSecret();
  if (!secret) {
    throw new Error('Autenticação não configurada no servidor (defina APP_PASSWORD e SESSION_SECRET).');
  }

  const now = Math.floor(Date.now() / 1000);
  const exp = now + SESSION_DURATION_SECONDS;
  const payload = Buffer.from(JSON.stringify({ role: 'owner', iat: now, exp })).toString('base64url');
  const signature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${signature}`;
}

/**
 * Valida o token de sessão stateless (exige exatamente 2 segmentos, assinatura válida,
 * role === 'owner' e expiração dentro do TTL permitido).
 */
export function verifySessionToken(token: string | undefined | null): boolean {
  if (!token) return false;
  const secret = getSigningSecret();
  if (!secret) return false;

  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, signature] = parts;
  if (!payload || !signature) return false;

  const expectedSignature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('base64url');

  if (!safeCompare(signature, expectedSignature)) {
    return false;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      role?: unknown;
      exp?: unknown;
    };
    if (decoded.role !== 'owner') return false;
    if (typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) return false;

    const now = Math.floor(Date.now() / 1000);
    // Rejeita tokens expirados ou forjados com TTL acima do limite da aplicação
    if (decoded.exp <= now || decoded.exp > now + SESSION_DURATION_SECONDS + 300) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Verifica se uma requisição possui sessão válida via Cookie mt_session ou
 * Authorization: Bearer <APP_PASSWORD>.
 * FAIL-CLOSED em produção se as credenciais não estiverem configuradas.
 */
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

/**
 * Defesa em profundidade para Route Handlers de API protegidos por sessão.
 * Retorna NextResponse 401 se não autenticado, ou null se autorizado.
 */
export function requireApiAuth(request: NextRequest): NextResponse | null {
  if (!isRequestAuthenticated(request)) {
    return NextResponse.json(
      { error: 'Não autorizado. Faça login para continuar.' },
      { status: 401 },
    );
  }
  return null;
}

/**
 * Valida estritamente o token Bearer para o Cron semanal (apenas CRON_SECRET).
 */
export function verifyCronToken(request: NextRequest): boolean {
  const expected = getTrimmedEnv('CRON_SECRET');
  if (!expected) return false;

  const provided = extractStrictBearerToken(request);
  if (!provided) return false;

  return safeCompare(provided, expected);
}

/**
 * Valida estritamente o token Bearer para rotas de integração do Personal Trainer
 * (isolado exclusivamente em ECOSYSTEM_SYNC_SECRET; fallback dev somente fora de produção).
 */
export function verifyTrainerToken(request: NextRequest): boolean {
  const provided = extractStrictBearerToken(request);
  if (!provided) return false;

  const expected =
    getTrimmedEnv('ECOSYSTEM_SYNC_SECRET') ||
    (!isProduction() ? DEV_FALLBACK_TRAINER_SECRET : '');

  if (!expected) return false;

  return safeCompare(provided, expected);
}
