import { NextRequest, NextResponse } from 'next/server';
import { runRecalibration } from '@/lib/recalibrationService';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { checkRateLimit } from '@/lib/rateLimit';

export const maxDuration = 60;

/**
 * POST /api/ai/recalibrate
 *
 * Gatilho manual para a recalibração da IA árbitro (Portão Semanal Único).
 * Autenticado estritamente via sessão web (mt_session) ou Bearer APP_PASSWORD.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const rateLimited = checkRateLimit(request, {
    scope: 'ai:recalibrate',
    maxRequests: 5,
    windowMs: 15 * 60 * 1000,
  });
  if (rateLimited) return rateLimited;

  try {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Serviço de IA não configurado no servidor.' }, { status: 500 });
    }

    const { result, signals } = await runRecalibration(apiKey, userId);

    return NextResponse.json({
      success: true,
      confidence: result.confidence,
      dataQuality: {
        calorieEntries: signals.calorieEntriesCount,
        effectiveCalorieDays: signals.effectiveCalorieDays,
        exactDaysCount: signals.exactDaysCount,
        weightEntries: signals.weightEntriesCount,
      },
      recalibration: result,
    });
  } catch (error) {
    console.error('[POST /api/ai/recalibrate] Falha na recalibração manual.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
