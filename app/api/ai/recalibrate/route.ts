import { NextRequest, NextResponse } from 'next/server';
import { runRecalibration } from '@/lib/recalibrationService';
import { isRequestAuthenticated } from '@/lib/auth';

export const maxDuration = 60;

/**
 * POST /api/ai/recalibrate
 *
 * Gatilho manual para a recalibração da IA árbitro.
 * Executa os Steps 1+2 do pipeline (sinais do motor + decisão da IA)
 * sem gerar o relatório narrativo completo.
 *
 * Autenticado via sessão do usuário (cookie mt_session) ou Bearer token (CRON_SECRET).
 */
export async function POST(request: NextRequest) {
  try {
    if (!isRequestAuthenticated(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Missing OPENROUTER_API_KEY' }, { status: 500 });
    }

    const { result, signals } = await runRecalibration(apiKey);

    return NextResponse.json({
      success: true,
      confidence: result.confidence,
      dataQuality: {
        calorieEntries: signals.calorieEntriesCount,
        weightEntries: signals.weightEntriesCount,
      },
      recalibration: result,
    });
  } catch (error) {
    console.error('[POST /api/ai/recalibrate] Falha na recalibração manual.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
