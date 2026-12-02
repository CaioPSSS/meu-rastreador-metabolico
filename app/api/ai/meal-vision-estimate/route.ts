import { NextRequest, NextResponse } from 'next/server';
import { estimateMealFromVision } from '@/lib/ai/mealVisionEstimate';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { imageAiPostSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';
import { checkRateLimit } from '@/lib/rateLimit';

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const rateLimited = checkRateLimit(request, {
    scope: 'ai:meal-vision',
    maxRequests: 15,
    windowMs: 10 * 60 * 1000,
  });
  if (rateLimited) return rateLimited;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = imageAiPostSchema.safeParse(json.data);
  if (!parsed.success) {
    const isTooBig = parsed.error.issues.some((i) => i.code === 'too_big' && i.path[0] === 'image');
    if (isTooBig) {
      return NextResponse.json(
        { error: 'Imagem muito grande. Reduza a resolução ou envie uma foto menor.' },
        { status: 413 },
      );
    }
    return zodErrorResponse(parsed.error);
  }

  try {
    const estimation = await estimateMealFromVision(
      parsed.data.image,
      parsed.data.userContext,
      parsed.data.mealName,
    );

    return NextResponse.json({ success: true, data: estimation });
  } catch (err: unknown) {
    console.error('[api/ai/meal-vision-estimate] Erro:', err);
    return NextResponse.json(
      { error: 'Não foi possível estimar a refeição por visão computacional. Tente outra foto ou insira manualmente.' },
      { status: 500 },
    );
  }
}
