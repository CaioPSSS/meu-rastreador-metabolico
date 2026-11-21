import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { Prisma } from '@prisma/client';
import { runRecalibration } from '@/lib/recalibrationService';
import { buildWeekSummary, computeMotorSignals } from '@/lib/motorSignals';
import { safeCompare } from '@/lib/auth';

export const maxDuration = 300;

// ---------------------------------------------------------------------------
// Prompt do sistema — Fisiologista Narrativo
// Mantém o formato clínico e otimizado para WhatsApp.
// ---------------------------------------------------------------------------
const DEFAULT_SYSTEM_PROMPT = `Você é um fisiologista esportivo de elite e cientista de dados. Sua análise deve ser fria, realista e estritamente baseada em termodinâmica e fisiologia do exercício. Zero condescendência ou motivação vazia. Vá direto aos números e fatos.

CONTEXTO: Indivíduo com foco em perda de gordura, mantendo massa magra, praticando treino híbrido (musculação + cardio) e monitorando métricas diárias (peso, calorias ingeridas, calorias gastas em treinos, proteína, sono e estresse). O ecossistema sincroniza treinos automaticamente registrando caloriesBurned e trainingType.

INTEGRAÇÃO DE EXERCÍCIO E REGISTRO RETROSPECTIVO:
- O sistema aplica um eat-back moderado de 65% das calorias de treino ao orçamento diário do usuário. Portanto, consumir mais calorias em dias de treino intenso é termodinamicamente compensado e esperado.
- Treinos intensos de membros inferiores ou corrida prolongada causam microlesões e inflamação aguda benéfica, resultando em retenção hídrica temporária de 0.5 a 1.5kg por 24-48h. Diferencie retenção inflamatória de ganho de gordura.
- Os dias podem ter origem "tracked" (pesados na balança, peso 1.0), "partial_completed" (parte pesada + restante estimado, peso 0.75), "retrospective_recall" (recordatório alimentar via IA, peso 0.65) ou "retrospective_scale" (escala qualitativa rápida, peso 0.40).
- Diferencie sempre dados pesados de estimados (~kcal). Use os campos adherenceTier e recallText para explicar oscilações/platôs na balança (ex.: sódio/glicogênio ou excesso calórico de fugas) sem confundir fuga comportamental com queda metabólica. Em períodos com poucos dias exatos (retomada após viagem/pausa), foque o plano de ação na consistência de retorno.

DIRETRIZES DE FORMATAÇÃO (Otimizado para WhatsApp):
- Seja ultra direto. Sem introduções polidas, saudações ou encerramentos longos.
- Use parágrafos curtos e objetivos.
- Use *negrito* exclusivamente para destacar números, métricas e metas.
- Use emojis APENAS como ícones estruturais para organizar os tópicos (ex: 📊, 🥩, ⚠️, ⚙️, 🎯).
- Se houver diretrizes prescritas no ciclo anterior, conecte o diagnóstico avaliando objetivamente a adesão antes de emitir novas diretrizes.

ESTRUTURA OBRIGATÓRIA DA RESPOSTA:
📊 *Termodinâmica:* Avalie a reta de tendência real de peso vs. déficit acumulado (filtre o ruído de retenção de fluidos pós-treino, glicogênio e dias estimados/fugas), integrando o gasto real de treinos (caloriesBurned), focando no desempenho da semana e depois no acumulado.
🥩 *Composição:* Julgue o aporte proteico e o risco de catabolismo frente ao volume/intensidade dos treinos realizados (correlacione dias de treino vs descanso e eventuais dias de baixa proteína nos recordatórios).
⚠️ *Sinal Clínico:* Correlacione estresse/sono com recuperação muscular e possíveis estagnações na balança (retenção hídrica por cortisol, inflamação pós-treino ou fugas alimentares ricas em sódio/carbo).
⚙️ *Decisão de Meta:* Informe a decisão do motor de recalibração e o raciocínio em 1-2 frases diretas. Se a meta foi ajustada, indique o novo valor.
🎯 *Plano de Ação:* Se houver plano anterior, avalie em 1 frase se as diretrizes anteriores foram cumpridas. Em seguida, forneça exatamente 3 novas diretrizes táticas, milimétricas e de alta eficiência para a próxima semana (abrangendo treino, nutrição ou recuperação).`;

const SYSTEM_PROMPT = process.env.AI_SYSTEM_PROMPT || DEFAULT_SYSTEM_PROMPT;

// ---------------------------------------------------------------------------

/**
 * Extrai as diretrizes táticas da seção 🎯 do relatório narrativo.
 * Armazenadas em AiReport.recommendations para alimentar prompts futuros.
 */
function extractRecommendations(reportText: string): string[] {
  const idx = reportText.indexOf('🎯');
  if (idx === -1) return [];
  return reportText
    .slice(idx)
    .split('\n')
    .slice(1) // pula a linha do cabeçalho 🎯
    .map((l) => l.replace(/^\s*[\d\-*•·]+\.?\s*/, '').trim())
    .filter((l) => l.length > 20)
    .slice(0, 5);
}

/**
 * Chama a API do OpenRouter com fallback automático.
 */
async function callOpenRouterNarrative(
  apiKey: string,
  userPrompt: string,
): Promise<string> {
  const models = [
    process.env.OPENROUTER_MODEL,
    'deepseek/deepseek-chat-v3-0324',
    'google/gemini-2.5-flash',
    'openai/gpt-4o-mini',
  ].filter((m): m is string => Boolean(m));

  const errors: string[] = [];

  for (const model of models) {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://meu-rastreador-metabolico.vercel.app',
          'X-Title': 'Metabolic Tracker AI Cron',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });

      if (response.ok) {
        const result = await response.json();
        console.log('[cron/ai-analysis] Resposta OpenRouter:', JSON.stringify({
          model: result.model || model,
          hasChoices: Array.isArray(result.choices),
          contentLength: result.choices?.[0]?.message?.content?.length ?? 0,
          error: result.error ?? null,
        }));
        const content: string | undefined = result.choices?.[0]?.message?.content;
        if (content && !result.error) return content;
        if (result.error) {
          errors.push(`${model}: ${JSON.stringify(result.error)}`);
        }
      } else {
        const errText = await response.text();
        errors.push(`${model} (${response.status}): ${errText.slice(0, 150)}`);
        console.warn(`[cron/ai-analysis] Modelo ${model} retornou status ${response.status}. Tentando próximo...`);
      }
    } catch (err) {
      errors.push(`${model}: ${String(err).slice(0, 150)}`);
      console.warn(`[cron/ai-analysis] Erro no modelo ${model}:`, err);
    }
  }

  throw new Error(`Todos os modelos do OpenRouter falharam: ${errors.join(' | ')}`);
}

// ---------------------------------------------------------------------------
// GET /api/cron/ai-analysis
//
// Pipeline completo semanal:
//   Step 1 — Motor determinístico: sinais + confidence + weekSummary
//   Step 2 — IA Árbitro: decide e aplica (ou não) ajuste de meta
//   Step 3 — IA Narrativo: relatório clínico semanal (com decisão de meta incluída)
//   Step 4 — Persistência: AiReport com weekSummary + recalibration + recommendations
//   Step 5 — WhatsApp: envia o relatório
// ---------------------------------------------------------------------------
export async function GET(request: NextRequest) {
  try {
    const authHeader = request.headers.get('authorization');
    const expectedToken = process.env.CRON_SECRET;
    const providedToken = authHeader?.replace(/^Bearer\s+/i, '').trim() ?? '';

    if (!expectedToken || !providedToken || !safeCompare(providedToken, expectedToken)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Missing OPENROUTER_API_KEY' }, { status: 500 });
    }

    // ── Step 1: Buscar dados e calcular sinais do motor ─────────────────────
    const [logs, settings] = await Promise.all([
      prisma.dailyLog.findMany({ orderBy: { date: 'desc' }, take: 21 }),
      prisma.userSettings.findUnique({ where: { id: 'singleton' } }),
    ]);

    const motorSignals = settings
      ? computeMotorSignals(logs, settings)
      : null;
    const weekSummary = motorSignals && settings
      ? buildWeekSummary(logs, motorSignals)
      : null;

    // ── Step 2: IA Árbitro — recalibração de meta ────────────────────────────
    let recalibrationResult = null;
    try {
      const { result } = await runRecalibration(apiKey);
      recalibrationResult = result;
      console.log('[cron/ai-analysis] Recalibração concluída:', {
        confidence: result.confidence,
        applied: result.applied,
        delta: result.delta,
      });
    } catch (recalibrationError) {
      console.error('[cron/ai-analysis] Falha na recalibração (continuando com narrativa):', recalibrationError);
    }

    // ── Step 3: Construir prompt narrativo ───────────────────────────────────
    // Busca os últimos 14 logs para o payload narrativo (separado dos 21 do motor)
    // e o último AiReport para dar continuidade e memória clínica à análise.
    interface StoredRecalibration {
      applied?: boolean;
      newTarget?: number;
      previousTarget?: number;
      delta?: number;
      reasoning?: string;
    }

    const [narrativeLogs, lastReport] = await Promise.all([
      prisma.dailyLog.findMany({
        orderBy: { date: 'desc' },
        take: 14,
      }),
      prisma.aiReport.findFirst({
        orderBy: { createdAt: 'desc' },
        select: {
          createdAt: true,
          recommendations: true,
          recalibration: true,
          weekSummary: true,
        },
      }),
    ]);

    const settingsForPayload = settings ?? await prisma.userSettings.findUnique({ where: { id: 'singleton' } });

    const leanPayload = narrativeLogs
      .slice()
      .reverse()
      .map((log) => ({
        date: typeof log.date === 'string' ? log.date.slice(0, 10) : new Date(log.date).toISOString().slice(0, 10),
        weight: log.weight ?? null,
        caloriesConsumed: log.caloriesConsumed ?? null,
        caloriesBurned: log.caloriesBurned ?? null,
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
        recallText: log.recallText ? log.recallText.slice(0, 220) : null,
      }));

    const settingsPayload = settingsForPayload
      ? {
        age: settingsForPayload.age,
        height: settingsForPayload.height,
        gender: settingsForPayload.gender,
        activityLevel: settingsForPayload.activityLevel,
        goal: settingsForPayload.goal,
        weeklyRate: settingsForPayload.weeklyRate,
        currentCalorieTarget: settingsForPayload.currentCalorieTarget,
      }
      : null;

    // Contexto da decisão de meta para o prompt narrativo
    const recalibrationContext = recalibrationResult
      ? `\n\nDECISÃO DO MOTOR DE RECALIBRAÇÃO (para incluir na seção ⚙️):
- Confiança dos dados: ${recalibrationResult.confidence.toUpperCase()}
- Reasoning: ${recalibrationResult.reasoning}
- Meta: ${recalibrationResult.applied
    ? `AJUSTADA de ${recalibrationResult.previousTarget} para ${recalibrationResult.newTarget} kcal (${recalibrationResult.delta > 0 ? '+' : ''}${recalibrationResult.delta} kcal)`
    : `MANTIDA em ${recalibrationResult.previousTarget} kcal`}`
      : '';

    // Memória histórica da análise da semana anterior
    let previousMemoryContext = '';
    if (lastReport) {
      const prevDate = lastReport.createdAt instanceof Date
        ? lastReport.createdAt.toISOString().slice(0, 10)
        : String(lastReport.createdAt).slice(0, 10);
      const prevRecal = lastReport.recalibration as StoredRecalibration | null;
      const prevRecs = (Array.isArray(lastReport.recommendations) ? lastReport.recommendations : []) as string[];

      const memoryLines: string[] = [
        `\n\nMEMÓRIA DA SEMANA ANTERIOR (Relatório gerado em ${prevDate}):`,
      ];

      if (prevRecal) {
        memoryLines.push(
          `- Meta calórica na semana passada: ${prevRecal.applied ? `Ajustada para ${prevRecal.newTarget} kcal (${prevRecal.delta && prevRecal.delta > 0 ? '+' : ''}${prevRecal.delta} kcal)` : `Mantida em ${prevRecal.previousTarget} kcal`}`,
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
        `AVALIAÇÃO DE ADESÃO: Compare os dados dos últimos dias com as diretrizes acima e avalie se houve adesão às diretrizes passadas.`
      );

      previousMemoryContext = memoryLines.join('\n');
    }

    const narrativePrompt =
      `Analise a seguinte janela metabólica das últimas 2 semanas. Trate dados ausentes como lacunas — não invente valores.` +
      `\n\nHistórico das últimas 2 semanas:\n${JSON.stringify(leanPayload, null, 2)}` +
      `\n\nConfiguração e meta do usuário:\n${JSON.stringify(settingsPayload, null, 2)}` +
      recalibrationContext +
      previousMemoryContext;

    // ── Step 3 (cont.): Gerar relatório narrativo ────────────────────────────
    const reportText = await callOpenRouterNarrative(apiKey, narrativePrompt);

    const recommendations = extractRecommendations(reportText);

    // ── Step 4: Persistir AiReport com memória acumulativa ───────────────────
    await prisma.aiReport.create({
      data: {
        content: reportText,
        isRead: false,
        weekSummary: (weekSummary as unknown as Prisma.InputJsonValue) ?? undefined,
        recommendations: recommendations.length > 0 ? recommendations : undefined,
        recalibration: (recalibrationResult as unknown as Prisma.InputJsonValue) ?? undefined,
      },
    });

    // ── Step 5: WhatsApp (CallMeBot) ──────────────────────────────────────────
    // Envio como mensagem única para respeitar o rate limit do CallMeBot (1 msg / 2s)
    // e garantir que o relatório chegue de forma coesa e ordenada no WhatsApp.
    const whatsappNumber = process.env.WHATSAPP_NUMBER;
    const callMeBotKey = process.env.CALLMEBOT_API_KEY;

    if (whatsappNumber && callMeBotKey) {
      const cleanPhone = whatsappNumber.replace(/\D/g, '');
      const url = `https://api.callmebot.com/whatsapp.php?phone=${cleanPhone}&text=${encodeURIComponent(reportText)}&apikey=${callMeBotKey}`;
      try {
        const response = await fetch(url, { method: 'GET' });
        const responseText = await response.text();
        const lowerResponse = responseText.toLowerCase();

        if (
          !response.ok ||
          lowerResponse.includes('error') ||
          lowerResponse.includes('rate limit') ||
          lowerResponse.includes('invalid apikey')
        ) {
          console.error('[cron/ai-analysis] CallMeBot retornou aviso/erro no envio do WhatsApp:', {
            status: response.status,
            statusText: response.statusText,
            responsePreview: responseText.slice(0, 300),
          });
        } else {
          console.log('[cron/ai-analysis] WhatsApp enviado com sucesso via CallMeBot.');
        }
      } catch (notificationError) {
        console.error('[cron/ai-analysis] Falha de rede ao conectar com CallMeBot.', notificationError);
      }
    }

    return NextResponse.json({
      success: true,
      recalibration: recalibrationResult,
      reportLength: reportText.length,
      recommendationsExtracted: recommendations.length,
    });
  } catch (error) {
    console.error('[cron/ai-analysis] Falha na análise semanal de IA.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}