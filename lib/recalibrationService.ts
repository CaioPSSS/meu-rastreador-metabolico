import { prisma } from './prisma';
import { computeMotorSignals, buildWeekSummary, MotorSignals, WeekSummary } from './motorSignals';

// ---------------------------------------------------------------------------
// Tipos
// ---------------------------------------------------------------------------

export interface RecalibrationResult {
  confidence: 'high' | 'medium' | 'low';
  previousTarget: number;
  newTarget: number;
  delta: number;
  reasoning: string;
  shouldAdjust: boolean;
  applied: boolean;
  appliedAt: string | null;
}

interface AiArbitrationResponse {
  shouldAdjust: boolean;
  newTarget: number;
  delta: number;
  reasoning: string;
}

// ---------------------------------------------------------------------------
// Prompt do sistema — IA Árbitro de Meta
// ---------------------------------------------------------------------------

const ARBITER_SYSTEM_PROMPT = `Você é um sistema de controle metabólico de precisão.
Sua ÚNICA tarefa é decidir se a meta calórica do usuário deve ser ajustada neste ciclo semanal.
Os sinais que você receberá foram calculados deterministicamente por um motor matemático — não questione os números.

REGRAS OBRIGATÓRIAS:
1. Só ajuste a meta se a tendência de peso for significativamente diferente do objetivo declarado.
2. O ajuste máximo permitido é ±200 kcal por ciclo. Não proponha delta fora desse intervalo.
3. Se o compliance calórico for < 70%, a causa provável é aderência comportamental, não meta errada. Nesse caso, NÃO ajuste — informe o diagnóstico.
4. Se a tendência de peso já estiver dentro de 50% da taxa desejada, mantenha a meta.
5. Justifique em exatamente 2 frases, citando os números específicos que motivaram a decisão.
6. Retorne APENAS JSON válido, sem markdown, sem texto adicional fora do JSON.
7. O usuário recebe um bônus diário de 65% das calorias queimadas em exercício (eat-back equilibrado, dados do Strava e cálculos baseados em séries/RPE/peso). Considere isso ao avaliar se a meta calórica BASE precisa de ajuste — a meta base é o alvo SEM exercício.
8. Considere a proporção de dias exatos (pesados) vs. estimados/retrospectivos (recordatório IA, parcial completado ou escala rápida). Quando a estagnação ou ganho de peso coincidir com dias marcados como fuga alimentar (minor_deviation, off_diet ou binge), trate como desvio comportamental e NÃO reduza a meta base por falsa queda metabólica.`;

// ---------------------------------------------------------------------------
// Construção do prompt de arbitragem
// ---------------------------------------------------------------------------

function buildArbiterPrompt(
  signals: MotorSignals,
  settings: { currentCalorieTarget: number; goal: string; weeklyRate: number },
  recentSummaries: WeekSummary[],
): string {
  const summaryContext = recentSummaries.length > 0
    ? JSON.stringify(recentSummaries, null, 2)
    : 'Sem histórico anterior disponível.';

  const modeSummary =
    `${signals.exactDaysCount} exatos, ${signals.loggingModeCounts.partial_completed} parciais completados, ` +
    `${signals.loggingModeCounts.retrospective_recall} recordatórios IA, ${signals.loggingModeCounts.retrospective_scale} escalas rápidas ` +
    `(dias efetivos ponderados: ${signals.effectiveCalorieDays})`;

  const adherenceEntries = Object.entries(signals.adherenceBreakdown)
    .filter(([, count]) => (count ?? 0) > 0)
    .map(([tier, count]) => `${tier}: ${count}`)
    .join(', ');

  return `SINAIS DO MOTOR (calculados deterministicamente — não questione os valores):
- TDEE empírico (EWMA, ponderado por confiabilidade): ${signals.tdeeEmpirical ?? 'insuficiente'} kcal
- Tendência de peso (últimos 7d): ${signals.weightTrendKgPerWeek ?? 'insuficiente'} kg/semana (positivo = ganho, negativo = perda)
- Calorias médias consumidas (ponderadas): ${signals.avgCaloriesIn ?? 'insuficiente'} kcal/dia
- Compliance calórico: ${signals.calorieCompliance}% (dias com consumo dentro de ±150 kcal da meta e sem fuga alimentar)
- Compliance proteico: ${signals.avgProteinPerKg ?? 'insuficiente'} g/kg (referência: ≥1.6 g/kg)
- Qualidade dos dados: ${signals.confidence.toUpperCase()} — ${modeSummary} | ${signals.weightEntriesCount} pesagens nos últimos 14 dias
- Fugas/Escala retrospectiva na janela: ${adherenceEntries || 'nenhum dia retrospectivo'}
- Gasto médio de exercício (dias de treino): ${signals.avgExerciseBurn ?? 'sem dados'} kcal/dia (${signals.trainingDaysCount ?? 0} dias de treino nos últimos 14 dias). Fator eat-back de 65% é aplicado ao orçamento diário visível do usuário.
- Meta calórica atual: ${settings.currentCalorieTarget} kcal/dia
- Objetivo: ${settings.goal} | Taxa semanal desejada: ${settings.weeklyRate} kg/semana

CONTEXTO HISTÓRICO (semanas anteriores):
${summaryContext}

INSTRUÇÃO:
Decida se a meta deve mudar esta semana. Justifique em exatamente 2 frases citando os números.
Retorne APENAS este JSON válido:
{"shouldAdjust": boolean, "newTarget": number, "delta": number, "reasoning": "string"}`;
}

// ---------------------------------------------------------------------------
// callOpenRouter — chamada à API com fallback
// ---------------------------------------------------------------------------

async function callOpenRouter(
  apiKey: string,
  userPrompt: string,
): Promise<string> {
  const models = [
    process.env.OPENROUTER_MODEL,
    'deepseek/deepseek-chat-v3-0324',
    'google/gemini-2.5-flash',
    'openai/gpt-4o-mini',
  ].filter((m): m is string => Boolean(m));

  for (const model of models) {
    try {
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': 'https://meu-rastreador-metabolico.vercel.app',
          'X-Title': 'Metabolic Tracker Recalibration',
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: ARBITER_SYSTEM_PROMPT },
            { role: 'user', content: userPrompt },
          ],
        }),
      });

      if (response.ok) {
        const result = await response.json();
        const content: string | undefined = result.choices?.[0]?.message?.content;
        if (content && !result.error) return content;
      } else {
        console.warn(`[recalibrationService] Modelo ${model} retornou status ${response.status}. Tentando próximo...`);
      }
    } catch (err) {
      console.warn(`[recalibrationService] Erro de rede no modelo ${model}:`, err);
    }
  }

  throw new Error('[recalibrationService] Todos os modelos do OpenRouter falharam.');
}

// ---------------------------------------------------------------------------
// parseArbiterResponse — extrai e valida o JSON da resposta da IA
// ---------------------------------------------------------------------------

function parseArbiterResponse(rawContent: string): AiArbitrationResponse | null {
  try {
    // Extrai o bloco JSON mesmo se a IA envolver em markdown ou texto extra
    const jsonMatch = rawContent.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    if (
      typeof parsed.shouldAdjust !== 'boolean' ||
      typeof parsed.newTarget !== 'number' ||
      typeof parsed.delta !== 'number' ||
      typeof parsed.reasoning !== 'string'
    ) {
      return null;
    }
    return parsed as AiArbitrationResponse;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// runRecalibration — função principal exportada
//
// Fluxo:
//   1. Busca logs e settings
//   2. Calcula sinais do motor (confidence determinística)
//   3. Se confidence === 'low', retorna sem chamar a IA (economiza API)
//   4. Busca últimas 3 weekSummary do histórico
//   5. Chama a IA árbitro
//   6. Valida resposta aritmeticamente (server-side)
//   7. Se válido e shouldAdjust: atualiza UserSettings (coordena com o gate semanal)
//   8. Retorna RecalibrationResult completo
// ---------------------------------------------------------------------------

export async function runRecalibration(apiKey: string): Promise<{
  result: RecalibrationResult;
  signals: MotorSignals;
  weekSummary: WeekSummary;
}> {
  // 1. Buscar dados
  const [logs, settings, recentReports] = await Promise.all([
    prisma.dailyLog.findMany({ orderBy: { date: 'desc' }, take: 21 }),
    prisma.userSettings.findUnique({ where: { id: 'singleton' } }),
    prisma.aiReport.findMany({
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: { weekSummary: true, createdAt: true },
    }),
  ]);

  if (!settings) throw new Error('[recalibrationService] UserSettings não encontrado.');

  // Gate temporal: evitar duplo-recálculo (motor determinístico + IA árbitro)
  // Se a meta já foi ajustada nos últimos 3 dias, pular recalibração.
  if (settings.lastRecalcAt) {
    const daysSinceLastRecalc = Math.floor(
      (Date.now() - new Date(settings.lastRecalcAt).getTime()) / 86_400_000
    );
    if (daysSinceLastRecalc < 3) {
      const baseResult: RecalibrationResult = {
        confidence: 'low',
        previousTarget: settings.currentCalorieTarget,
        newTarget: settings.currentCalorieTarget,
        delta: 0,
        reasoning:
          `Meta já foi recalculada há ${daysSinceLastRecalc} dia(s) ` +
          `(motivo: '${settings.recalcReason ?? 'desconhecido'}'). ` +
          `Aguardando mínimo de 3 dias entre ajustes para evitar oscilação.`,
        shouldAdjust: false,
        applied: false,
        appliedAt: null,
      };
      // Still compute signals and summary for the report even if not recalibrating
      const signals = computeMotorSignals(logs, settings);
      const weekSummary = buildWeekSummary(logs, signals);
      return { result: baseResult, signals, weekSummary };
    }
  }

  // 2. Calcular sinais determinísticos
  const signals = computeMotorSignals(logs, settings);
  const weekSummary = buildWeekSummary(logs, signals);

  const baseResult: RecalibrationResult = {
    confidence: signals.confidence,
    previousTarget: settings.currentCalorieTarget,
    newTarget: settings.currentCalorieTarget,
    delta: 0,
    reasoning: '',
    shouldAdjust: false,
    applied: false,
    appliedAt: null,
  };

  // 3. Dados insuficientes → não chamar IA
  if (signals.confidence === 'low') {
    baseResult.reasoning =
      `Dados insuficientes para recalibração: ${signals.effectiveCalorieDays} dias efetivos ponderados` +
      ` (${signals.exactDaysCount} exatos, ${signals.estimatedDaysCount} estimados) e ${signals.weightEntriesCount} pesagens nos últimos 14 dias.` +
      ` Mínimo necessário: 7 dias efetivos, 4 dias exatos e 4 pesagens. Meta mantida em ${settings.currentCalorieTarget} kcal.`;
    return { result: baseResult, signals, weekSummary };
  }

  // 4. Contexto histórico (weekSummaries das últimas 3 semanas)
  const recentSummaries: WeekSummary[] = recentReports
    .filter((r) => r.weekSummary !== null)
    .map((r) => r.weekSummary as unknown as WeekSummary);

  // 5. Prompt e chamada à IA
  const userPrompt = buildArbiterPrompt(signals, settings, recentSummaries);
  let rawContent = '';
  try {
    rawContent = await callOpenRouter(apiKey, userPrompt);
  } catch (err) {
    baseResult.reasoning = `Falha na chamada à IA árbitro: ${String(err).slice(0, 200)}. Meta mantida.`;
    return { result: baseResult, signals, weekSummary };
  }

  // 6. Parsear e validar resposta
  const parsed = parseArbiterResponse(rawContent);

  if (!parsed) {
    baseResult.reasoning = `IA não retornou JSON válido. Resposta bruta: ${rawContent.slice(0, 200)}. Meta mantida.`;
    return { result: baseResult, signals, weekSummary };
  }

  const result = { ...baseResult };
  result.shouldAdjust = parsed.shouldAdjust;
  result.reasoning = parsed.reasoning;

  // Validação aritmética server-side
  const proposedTarget = Math.round(parsed.newTarget);
  const isValidRange = proposedTarget >= 1200 && proposedTarget <= 5000;
  const actualDelta = proposedTarget - settings.currentCalorieTarget;
  const isWithinMaxShift = Math.abs(actualDelta) <= 200;
  // Tolerância de 50 kcal para arredondamentos da IA
  const isDeltaConsistent = Math.abs(actualDelta - parsed.delta) <= 50;

  if (!isValidRange || !isWithinMaxShift || !isDeltaConsistent) {
    console.warn('[recalibrationService] Validação aritmética falhou:', {
      proposedTarget,
      proposedDelta: parsed.delta,
      actualDelta,
      isValidRange,
      isWithinMaxShift,
      isDeltaConsistent,
    });
    result.shouldAdjust = false;
    result.reasoning =
      `Proposta da IA (${proposedTarget} kcal, delta ${parsed.delta}) não passou na validação` +
      ` aritmética do servidor. Meta mantida em ${settings.currentCalorieTarget} kcal.`;
    return { result, signals, weekSummary };
  }

  result.newTarget = proposedTarget;
  result.delta = actualDelta; // Delta autoritativo (calculado server-side)

  // 7. Aplicar se shouldAdjust === true e passou na validação
  if (result.shouldAdjust) {
    await prisma.userSettings.update({
      where: { id: 'singleton' },
      data: {
        currentCalorieTarget: result.newTarget,
        previousCalorieTarget: settings.currentCalorieTarget,
        lastRecalcAt: new Date(),
        recalcReason: 'ai_decision',
      },
    });
    result.applied = true;
    result.appliedAt = new Date().toISOString();
    console.log(
      `[recalibrationService] Meta ajustada pela IA: ${settings.currentCalorieTarget} → ${result.newTarget} kcal` +
      ` (${result.delta > 0 ? '+' : ''}${result.delta} kcal)`,
    );
  }

  return { result, signals, weekSummary };
}
