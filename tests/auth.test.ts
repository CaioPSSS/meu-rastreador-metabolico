import { afterEach, describe, expect, it } from 'vitest';
import type { NextRequest } from 'next/server';
import {
  createSessionToken,
  getConfiguredPassword,
  isAuthConfigured,
  isRequestAuthenticated,
  safeCompare,
  verifyCronToken,
  verifyPassword,
  verifySessionToken,
  verifyTrainerToken,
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

describe('Auth & Security (Wave 0)', () => {
  it('fails closed in production when APP_PASSWORD is missing', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.APP_PASSWORD;
    delete process.env.SESSION_SECRET;
    delete process.env.AUTH_SECRET;

    expect(getConfiguredPassword()).toBe('');
    expect(isAuthConfigured()).toBe(false);
    expect(verifyPassword('')).toBe(false);
    expect(verifyPassword('admin123')).toBe(false);
    expect(() => createSessionToken()).toThrow();
    expect(verifySessionToken('invalid.token')).toBe(false);
  });

  it('isolates secrets across domains, supports AUTH_SECRET alias, and rejects malformed tokens', () => {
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

    const token = createSessionToken();
    expect(token.split('.')).toHaveLength(2);
    expect(verifySessionToken(token)).toBe(true);
    expect(verifySessionToken(`${token}.extra`)).toBe(false);
    expect(verifySessionToken(`${token.slice(0, -1)}Z`)).toBe(false);

    // Strict Bearer header
    expect(isRequestAuthenticated(mockReq({ authHeader: 'Bearer app-password-secret' }))).toBe(true);
    expect(isRequestAuthenticated(mockReq({ authHeader: 'app-password-secret' }))).toBe(false);
    expect(isRequestAuthenticated(mockReq({ authHeader: 'Bearer cron-only-secret' }))).toBe(false);
    expect(isRequestAuthenticated(mockReq({ cookie: token }))).toBe(true);

    // Cron secret isolated
    expect(verifyCronToken(mockReq({ authHeader: 'Bearer cron-only-secret' }))).toBe(true);
    expect(verifyCronToken(mockReq({ authHeader: 'Bearer app-password-secret' }))).toBe(false);

    // Trainer secret isolated
    expect(verifyTrainerToken(mockReq({ authHeader: 'Bearer trainer-only-secret' }))).toBe(true);
    expect(verifyTrainerToken(mockReq({ authHeader: 'Bearer cron-only-secret' }))).toBe(false);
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
