import { NextRequest, NextResponse } from 'next/server';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateLimitEntry>();
const MAX_BUCKETS = 2000;

function pruneExpired(now: number): void {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [key, entry] of buckets.entries()) {
    if (now > entry.resetAt) {
      buckets.delete(key);
    }
  }
  if (buckets.size > MAX_BUCKETS) {
    const excess = buckets.size - MAX_BUCKETS;
    let removed = 0;
    for (const key of buckets.keys()) {
      buckets.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function extractClientKey(request: NextRequest, scope: string): string {
  // Prefere x-real-ip / x-vercel-forwarded-for (definidos pela borda Vercel) antes de x-forwarded-for
  const realIp =
    request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip')?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  return `${scope}:${realIp}`;
}

/**
 * Rate limiter em memória com janela deslizante fixa, poda limitada contra memory leak
 * e cabeçalho padrão `Retry-After` em respostas HTTP 429 (AUD-P2-01, AUD-P2-04).
 */
export function checkRateLimit(
  request: NextRequest,
  options: { scope: string; maxRequests: number; windowMs: number },
): NextResponse | null {
  const now = Date.now();
  pruneExpired(now);

  const key = extractClientKey(request, options.scope);
  const current = buckets.get(key);

  if (!current || now > current.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + options.windowMs });
    return null;
  }

  if (current.count >= options.maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
    return NextResponse.json(
      { error: `Muitas requisições. Tente novamente em ${retryAfterSec}s.` },
      {
        status: 429,
        headers: {
          'Retry-After': String(retryAfterSec),
        },
      },
    );
  }

  current.count += 1;
  return null;
}

export function resetRateLimitsForTest(): void {
  buckets.clear();
}
