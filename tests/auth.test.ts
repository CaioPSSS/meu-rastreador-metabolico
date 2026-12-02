import { afterEach, describe, expect, it } from 'vitest';
import type { NextRequest } from 'next/server';
import {
  createSessionToken,
  getConfiguredPassword,
  hashUserPassword,
  isAuthConfigured,
  isRequestAuthenticated,
  parseSessionToken,
  safeCompare,
  verifyCronToken,
  verifyPassword,
  verifySessionToken,
  verifyTrainerToken,
  verifyUserPassword,
} from '@/lib/auth';
import { config as proxyConfig } from '@/proxy';
import { checkRateLimit, resetRateLimitsForTest } from '@/lib/rateLimit';

function mockReq(opts: { cookie?: string; authHeader?: string; ip?: string } = {}): NextRequest {
  const headers = new Headers();
  if (opts.authHeader !== undefined) headers.set('authorization', opts.authHeader);
  if (opts.ip) headers.set('x-real-ip', opts.ip);
  return {
    headers,
    cookies: {
      get: (name: string) => (name === 'mt_session' && opts.cookie ? { value: opts.cookie } : undefined),
    },
    nextUrl: new URL('https://app.example.com/api/test'),
    url: 'https://app.example.com/api/test',
  } as unknown as NextRequest;
}

const originalEnv = { ...process.env };

afterEach(() => {
  process.env = { ...originalEnv };
  resetRateLimitsForTest();
});

const SAMPLE_USER = {
  id: 'user_owner_1',
  email: 'Owner@Exemplo.COM',
  role: 'owner' as const,
};

describe('Auth & Security (Wave 0 + Multi-User Sync v2)', () => {
  it('fails closed in production when APP_PASSWORD is missing', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.APP_PASSWORD;
    delete process.env.SESSION_SECRET;
    delete process.env.AUTH_SECRET;

    expect(getConfiguredPassword()).toBe('');
    expect(isAuthConfigured()).toBe(false);
    expect(verifyPassword('')).toBe(false);
    expect(verifyPassword('admin123')).toBe(false);
    expect(() => createSessionToken(SAMPLE_USER)).toThrow();
    expect(verifySessionToken('invalid.token')).toBe(false);
  });

  it('isolates secrets across domains, binds userId in session, and supports trainer fallback secrets', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    process.env.APP_PASSWORD = 'app-password-secret';
    delete process.env.SESSION_SECRET;
    process.env.AUTH_SECRET = 'auth-signing-secret';
    process.env.CRON_SECRET = 'cron-only-secret';
    process.env.ECOSYSTEM_SYNC_SECRET = 'trainer-only-secret';

    expect(isAuthConfigured()).toBe(true);
    expect(verifyPassword('app-password-secret')).toBe(true);
    expect(verifyPassword('cron-only-secret')).toBe(false);
    expect(verifyPassword('trainer-only-secret')).toBe(false);
    expect(safeCompare('abc', 'abcd')).toBe(false);
    expect(safeCompare('same', 'same')).toBe(true);

    const token = createSessionToken(SAMPLE_USER);
    expect(token.split('.')).toHaveLength(2);
    expect(verifySessionToken(token)).toBe(true);
    expect(parseSessionToken(token)?.email).toBe('owner@exemplo.com');
    expect(parseSessionToken(token)?.userId).toBe('user_owner_1');
    expect(verifySessionToken(`${token}.extra`)).toBe(false);
    expect(verifySessionToken(`${token.slice(0, -1)}Z`)).toBe(false);

    // Strict Bearer header
    expect(isRequestAuthenticated(mockReq({ authHeader: 'Bearer app-password-secret' }))).toBe(true);
    expect(isRequestAuthenticated(mockReq({ authHeader: 'app-password-secret' }))).toBe(false);
    expect(isRequestAuthenticated(mockReq({ authHeader: 'Bearer cron-only-secret' }))).toBe(false);
    expect(isRequestAuthenticated(mockReq({ cookie: token }))).toBe(true);

    // Cron secret isolated strictly to CRON_SECRET
    expect(verifyCronToken(mockReq({ authHeader: 'Bearer cron-only-secret' }))).toBe(true);
    expect(verifyCronToken(mockReq({ authHeader: 'Bearer app-password-secret' }))).toBe(false);

    // Trainer secret: ECOSYSTEM_SYNC_SECRET + documented fallback APP_PASSWORD / CRON_SECRET
    expect(verifyTrainerToken(mockReq({ authHeader: 'Bearer trainer-only-secret' }))).toBe(true);
    expect(verifyTrainerToken(mockReq({ authHeader: 'Bearer app-password-secret' }))).toBe(true);
    expect(verifyTrainerToken(mockReq({ authHeader: 'Bearer cron-only-secret' }))).toBe(true);
    expect(verifyTrainerToken(mockReq({ authHeader: 'Bearer arbitrary-wrong-secret' }))).toBe(false);
  });

  it('hashes and verifies user passwords with scrypt + timingSafeEqual', () => {
    const hash = hashUserPassword('MinhaSenhaForte#123');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(verifyUserPassword('MinhaSenhaForte#123', hash)).toBe(true);
    expect(verifyUserPassword('SenhaErrada', hash)).toBe(false);
    expect(verifyUserPassword('1234', 'PENDING_INITIAL_SETUP')).toBe(false);
  });

  it('matches /api/:path* unconditionally in proxy.ts (blocks .png suffix bypass)', () => {
    expect(proxyConfig.matcher).toContain('/api/:path*');
  });

  it('enforces bounded rate limiting with Retry-After header', () => {
    const req = mockReq({ ip: '10.0.0.1' });
    expect(checkRateLimit(req, { scope: 'test', maxRequests: 2, windowMs: 60_000 })).toBeNull();
    expect(checkRateLimit(req, { scope: 'test', maxRequests: 2, windowMs: 60_000 })).toBeNull();
    const blocked = checkRateLimit(req, { scope: 'test', maxRequests: 2, windowMs: 60_000 });
    expect(blocked).not.toBeNull();
    expect(blocked?.status).toBe(429);
    expect(Number(blocked?.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  });
});
