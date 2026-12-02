import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { verifyTrainerToken } from '@/lib/auth';
import { resolveTrainerTargetUser } from '@/lib/serverAuth';
import { syncTrainerDailyActivity } from '@/lib/trainerSyncService';
import { parseJsonBody, trainerActivityPostSchema, zodErrorResponse } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  try {
    // 1. Validação de segurança estrita via Bearer ECOSYSTEM_SYNC_SECRET (com fallback APP_PASSWORD/CRON_SECRET)
    if (!verifyTrainerToken(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = trainerActivityPostSchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    // 2. Resolução estrita do usuário alvo (x-user-email prioritário -> HTTP 404 se desconhecido)
    const userResolution = await resolveTrainerTargetUser(request, parsed.data.userEmail);
    if (!userResolution.ok) {
      return NextResponse.json(userResolution.body, { status: userResolution.status });
    }

    // 3. Executa sincronização idempotente (replace_daily_total) 100% isolada por userId
    const syncResult = await syncTrainerDailyActivity({
      userId: userResolution.user.id,
      body: parsed.data,
      headerSchemaVersion: request.headers.get('x-sync-schema-version'),
      headerSourceApp: request.headers.get('x-source-app'),
      store: prisma,
      syncMealsForDay: syncDailyLogFromMeals,
    });

    return NextResponse.json(syncResult.body, { status: syncResult.status });
  } catch (error) {
    console.error('[API Trainer Activity] Falha ao processar atividade física recebida:', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
