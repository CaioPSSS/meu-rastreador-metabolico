import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { runRecalibration } from '@/lib/recalibrationService';
import { buildWeekSummary, computeMotorSignals } from '@/lib/motorSignals';
import { PENDING_SETUP_HASH, verifyCronToken } from '@/lib/auth';
import {
  DEFAULT_TEXT_MODELS,
  callOpenRouterWithFallback,
} from '@/lib/ai/openRouterClient';

export const maxDuration = 300;

const IDEMPOTENCY_WINDOW_MS = 12 * 60 * 60 * 1000; // 12h contra retries at-least-once da Vercel

function buildNarrativeSystemPrompt(goal?: string | null): string {
  const goalContext =
    goal === 'gain'
      ? 'Indivíduo com foco em hipertrofia limpa (ganho de massa magra controlando acúmulo de gordura)'
      : goal === 'maintenance'
        ? 'Indivíduo em fase de manutenção / recomposição corporal (estabilidade de peso e performance)'
        : 'Indivíduo com foco em perda de gordura preservando massa magra';

  const thermoFocus =
    goal === 'gain'
      ? 'reta de tendência real de peso vs. superávit acumulado'
      : goal === 'maintenance'
        ? 'estabilidade da reta de tendência de peso vs. equilíbrio energético'
        : 'reta de tendência real de peso vs. déficit acumulado';

  return `Você é um fisiologista esportivo de elite e cientista de dados. Sua análise deve ser fria, realista e estritamente baseada em termodinâmica e fisiologia do exercício. Zero condescendência ou motivação vazia. Vá direto aos números e fatos.

CONTEXTO: ${goalContext}, praticando treino híbrido (musculação + cardio) e monitorando métricas diárias (peso, calorias ingeridas, calorias gastas em treinos, proteína, sono e estresse). O ecossistema sincroniza treinos automaticamente registrando caloriesBurned (bruto), netCaloriesBurned (crédito líquido na dieta descontando 1.0 MET basal) e trainingType.

INTEGRAÇÃO DE EXERCÍCIO E REGISTRO RETROSPECTIVO:
- No Sync v2, o sistema usa netCaloriesBurned (crédito líquido sem basal) como crédito na dieta; em registros legados sem netCaloriesBurned, usa fallback de 65% do bruto. O TDEE base já desconta esse crédito líquido médio.
- Treinos intensos de membros inferiores ou corrida prolongada causam microlesões e inflamação aguda benéfica, resultando em retenção hídrica temporária de 0.5 a 1.5kg por 24-48h. Diferencie retenção inflamatória de ganho de gordura.
- Os dias podem ter origem "tracked" (pesados na balança), "partial_completed" (parte pesada + restante estimado), "retrospective_recall" (recordatório alimentar via IA) ou "retrospective_scale" (escala qualitativa rápida).
- Diferencie sempre dados pesados de estimados (~kcal). Use os campos adherenceTier e recallText para explicar oscilações/platôs na balança sem confundir fuga comportamental com queda metabólica.

DIRETRIZES DE FORMATAÇÃO:
- Seja ultra direto. Sem introduções polidas, saudações ou encerramentos longos.
- Use parágrafos curtos e objetivos.
- Use *negrito* exclusivamente para destacar números, métricas e metas.
- Use emojis APENAS no início de cada um dos 5 blocos obrigatórios abaixo (nunca repita esses emojis no meio do texto).
- Se houver diretrizes prescritas no ciclo anterior, avalie objetivamente a adesão antes das novas diretrizes.

ESTRUTURA OBRIGATÓRIA DA RESPOSTA (mantenha exatamente os 5 títulos com dois-pontos):
📊 *Termodinâmica:* Avalie a ${thermoFocus} (filtre o ruído de retenção de fluidos pós-treino, glicogênio e dias estimados/fugas), integrando o gasto real de treinos (bruto vs crédito líquido).
🥩 *Composição:* Julgue o aporte proteico e o risco de catabolismo (ou suporte anabólico) frente ao volume/intensidade dos treinos realizados.
⚠️ *Sinal Clínico:* Correlacione estresse/sono com recuperação muscular e possíveis estagnações na balança.
⚙️ *Decisão de Meta:* Informe a decisão do motor de recalibração e o raciocínio em 1-2 frases diretas. Se a meta foi ajustada, indique o novo valor.
🎯 *Plano de Ação:* Em 1 frase de abertura (sem numeração), avalie se as diretrizes anteriores foram cumpridas. Em seguida, forneça exatamente 3 novas diretrizes táticas numeradas (1., 2., 3.), milimétricas e de alta eficiência para a próxima semana.`;
}

export function extractRecommendations(reportText: string): string[] {
  const idx = reportText.indexOf('🎯');
  if (idx === -1) return [];

  const section = reportText.slice(idx);
  const lines = section
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const directives: string[] = [];
  for (const line of lines) {
    const match = /^(?:\*{1,2})?(?:\d+[\.\)]|[-•·])\s+(.+)$/.exec(line);
    if (match) {
      const cleaned = match[1].replace(/^\*+|\*+$/g, '').trim();
      if (cleaned.length > 15) {
        directives.push(cleaned);
      }
    }
  }

  return directives.slice(0, 5);
}

interface StoredRecalibration {
  applied?: boolean;
  newTarget?: number;
  previousTarget?: number;
  delta?: number;
  reasoning?: string;
}

export async function GET(request: NextRequest) {
  try {
    if (!verifyCronToken(request)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Serviço de IA não configurado no servidor.' }, { status: 500 });
    }

    // Executa análise semanal isoladamente para cada usuário ativo que já configurou perfil
    const activeUsers = await prisma.appUser.findMany({
      where: {
        isActive: true,
        passwordHash: { not: PENDING_SETUP_HASH },
        settings: { isNot: null },
      },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, email: true, role: true },
    });

    if (activeUsers.length === 0) {
      return NextResponse.json({
        success: true,
        skipped: true,
        reason: 'no_configured_users',
        results: [],
      });
    }

    const whatsappNumber = process.env.WHATSAPP_NUMBER;
    const callMeBotKey = process.env.CALLMEBOT_API_KEY;
    const appBaseUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://meu-rastreador-metabolico.vercel.app';

    const results: Array<{
      userId: string;
      role: string;
      skipped?: boolean;
      reason?: string;
      reportId?: string;
      recalibrationOk?: boolean;
      whatsappSent?: boolean;
    }> = [];

    for (const user of activeUsers) {
      // Idempotência 12h por usuário
      const recentReport = await prisma.aiReport.findFirst({
        where: { userId: user.id },
        orderBy: { createdAt: 'desc' },
        select: { id: true, createdAt: true },
      });

      if (recentReport && Date.now() - new Date(recentReport.createdAt).getTime() < IDEMPOTENCY_WINDOW_MS) {
        results.push({
          userId: user.id,
          role: user.role,
          skipped: true,
          reason: 'already_generated_recently',
          reportId: recentReport.id,
        });
        continue;
      }

      let recalibrationResult = null;
      let recalibrationOk = true;
      let weekSummary = null;
      try {
        const recal = await runRecalibration(apiKey, user.id);
        recalibrationResult = recal.result;
        weekSummary = recal.weekSummary;
      } catch (recalibrationError) {
        recalibrationOk = false;
        console.error('[cron/ai-analysis] Falha na recalibração do usuário:', user.id, recalibrationError);
      }

      const [logs28, freshSettings, lastReport] = await Promise.all([
        prisma.dailyLog.findMany({ where: { userId: user.id }, orderBy: { date: 'desc' }, take: 28 }),
        prisma.userSettings.findUnique({ where: { userId: user.id } }),
        prisma.aiReport.findFirst({
          where: { userId: user.id },
          orderBy: { createdAt: 'desc' },
          select: {
            createdAt: true,
            recommendations: true,
            recalibration: true,
            weekSummary: true,
          },
        }),
      ]);

      if (!weekSummary && freshSettings) {
        const fallbackSignals = computeMotorSignals(logs28, freshSettings);
        weekSummary = buildWeekSummary(logs28, fallbackSignals);
      }

      const narrativeLogs = logs28.slice(0, 14);
      const leanPayload = narrativeLogs
        .slice()
        .reverse()
        .map((log) => ({
          date: typeof log.date === 'string' ? log.date.slice(0, 10) : new Date(log.date).toISOString().slice(0, 10),
          weight: log.weight ?? null,
          caloriesConsumed: log.caloriesConsumed ?? null,
          caloriesBurned: log.caloriesBurned ?? null,
          grossCaloriesBurned: log.grossCaloriesBurned ?? log.caloriesBurned ?? null,
          netCaloriesBurned: log.netCaloriesBurned ?? null,
          trainingType: log.trainingType ?? null,
          sleepHours: log.sleepHours ?? null,
          waterIntake: log.waterIntake ?? null,
          stressLevel: log.stressLevel ?? null,
          mood: log.mood ?? null,
          proteinConsumed: log.proteinConsumed ?? null,
          waistCircumference: log.waistCircumference ?? null,
          loggingMode: log.loggingMode ?? 'tracked',
          adherenceTier: log.adherenceTier ?? null,
          proteinTier: log.proteinTier ?? null,
          estimatedRangeKcal:
            log.retrospectiveCaloriesMin != null && log.retrospectiveCaloriesMax != null
              ? [log.retrospectiveCaloriesMin, log.retrospectiveCaloriesMax]
              : null,
          recallText: log.recallText
            ? log.recallText.length > 300
              ? `${log.recallText.slice(0, 300)}...`
              : log.recallText
            : null,
        }));

      const settingsPayload = freshSettings
        ? {
            age: freshSettings.age,
            height: freshSettings.height,
            gender: freshSettings.gender,
            activityLevel: freshSettings.activityLevel,
            goal: freshSettings.goal,
            weeklyRate: freshSettings.weeklyRate,
            currentCalorieTarget: freshSettings.currentCalorieTarget,
          }
        : null;

      const recalibrationContext = recalibrationResult
        ? `\n\nDECISÃO DO MOTOR DE RECALIBRAÇÃO (para incluir na seção ⚙️):
- Confiança dos dados: ${recalibrationResult.confidence.toUpperCase()}
- Reasoning: ${recalibrationResult.reasoning}
- Meta: ${
            recalibrationResult.applied
              ? `AJUSTADA de ${recalibrationResult.previousTarget} para ${recalibrationResult.newTarget} kcal (${recalibrationResult.delta > 0 ? '+' : ''}${recalibrationResult.delta} kcal)`
              : `MANTIDA em ${recalibrationResult.previousTarget} kcal`
          }`
        : '';

      let previousMemoryContext = '';
      if (lastReport) {
        const prevDate =
          lastReport.createdAt instanceof Date
            ? lastReport.createdAt.toISOString().slice(0, 10)
            : String(lastReport.createdAt).slice(0, 10);
        const prevRecal = lastReport.recalibration as StoredRecalibration | null;
        const prevRecs = (Array.isArray(lastReport.recommendations) ? lastReport.recommendations : []) as string[];

        const memoryLines: string[] = [
          `\n\nMEMÓRIA DA SEMANA ANTERIOR (Relatório gerado em ${prevDate}):`,
        ];

        if (prevRecal) {
          memoryLines.push(
            `- Meta calórica na semana passada: ${
              prevRecal.applied
                ? `Ajustada para ${prevRecal.newTarget} kcal (${prevRecal.delta && prevRecal.delta > 0 ? '+' : ''}${prevRecal.delta} kcal)`
                : `Mantida em ${prevRecal.previousTarget} kcal`
            }`,
            `- Raciocínio clínico anterior: ${prevRecal.reasoning}`,
          );
        }

        if (prevRecs.length > 0) {
          memoryLines.push(
            `- Diretrizes táticas prescritas na semana passada para cumprimento nesta semana:`,
            ...prevRecs.map((rec, i) => `  ${i + 1}. ${rec}`),
          );
        }

        memoryLines.push(
          'AVALIAÇÃO DE ADESÃO: Compare os dados dos últimos dias com as diretrizes acima e avalie se houve adesão.',
        );

        previousMemoryContext = memoryLines.join('\n');
      }

      const narrativePrompt =
        `Analise a seguinte janela metabólica das últimas 2 semanas. Trate dados ausentes como lacunas — não invente valores.` +
        `\n\nHistórico das últimas 2 semanas:\n${JSON.stringify(leanPayload, null, 2)}` +
        `\n\nConfiguração e meta ATUAL do usuário:\n${JSON.stringify(settingsPayload, null, 2)}` +
        recalibrationContext +
        previousMemoryContext;

      const systemPrompt = process.env.AI_SYSTEM_PROMPT || buildNarrativeSystemPrompt(freshSettings?.goal);

      const narrativeResponse = await callOpenRouterWithFallback({
        apiKey,
        models: [process.env.OPENROUTER_MODEL, ...DEFAULT_TEXT_MODELS],
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: narrativePrompt },
        ],
        title: 'Metabolic Tracker AI Cron',
        logTag: 'cron/ai-analysis',
        temperature: 0.3,
        maxTokens: 1500,
        jsonMode: false,
        timeoutMs: 35_000,
        parse: (raw) => (raw.trim().length >= 80 ? raw.trim() : null),
      });

      const reportText = narrativeResponse.data;
      const recommendations = extractRecommendations(reportText);

      const createdReport = await prisma.aiReport.create({
        data: {
          userId: user.id,
          content: reportText,
          isRead: false,
          weekSummary: (weekSummary as unknown as Prisma.InputJsonValue) ?? undefined,
          recommendations: recommendations.length > 0 ? recommendations : undefined,
          recalibration: (recalibrationResult as unknown as Prisma.InputJsonValue) ?? undefined,
        },
      });

      let whatsappSent = false;
      if (user.role === 'owner' && whatsappNumber && callMeBotKey) {
        const cleanPhone = whatsappNumber.replace(/\D/g, '');
        const notificationText =
          `📊 Seu relatório metabólico semanal está pronto! ` +
          `Acesse o painel autenticado para ler a análise completa: ${appBaseUrl}`;
        const url = `https://api.callmebot.com/whatsapp.php?phone=${cleanPhone}&text=${encodeURIComponent(notificationText)}&apikey=${encodeURIComponent(callMeBotKey)}`;
        try {
          const response = await fetch(url, {
            method: 'GET',
            signal: AbortSignal.timeout(10_000),
          });
          const responseText = await response.text();
          const lowerResponse = responseText.toLowerCase();

          if (
            response.ok &&
            !lowerResponse.includes('error') &&
            !lowerResponse.includes('rate limit') &&
            !lowerResponse.includes('invalid apikey')
          ) {
            whatsappSent = true;
          }
        } catch (notificationError) {
          console.error('[cron/ai-analysis] Falha CallMeBot:', notificationError);
        }
      }

      results.push({
        userId: user.id,
        role: user.role,
        reportId: createdReport.id,
        recalibrationOk,
        whatsappSent,
      });
    }

    return NextResponse.json({
      success: true,
      processedUsers: results.length,
      results,
    });
  } catch (error) {
    console.error('[cron/ai-analysis] Falha na análise semanal de IA.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
