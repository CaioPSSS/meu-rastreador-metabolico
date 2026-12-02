import { NextRequest, NextResponse } from 'next/server';
import { extractNutritionFromImage } from '@/lib/ai/nutritionOcr';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { imageAiPostSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';
import { checkRateLimit } from '@/lib/rateLimit';

export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;

  const rateLimited = checkRateLimit(request, {
    scope: 'ai:nutrition-ocr',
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
    const extracted = await extractNutritionFromImage(parsed.data.image);
    return NextResponse.json({ success: true, data: extracted });
  } catch (err: unknown) {
    console.error('[api/ai/nutrition-ocr] Erro:', err);
    return NextResponse.json(
      { error: 'Não foi possível extrair a tabela nutricional da imagem. Verifique a iluminação e enquadramento.' },
      { status: 500 },
    );
  }
}
