import { prisma } from './prisma';
import { computeMotorSignals, buildWeekSummary, MotorSignals, WeekSummary } from './motorSignals';
import {
  MAX_CYCLE_SHIFT_KCAL,
  deduplicateAndSortLogs,
  getPrescribedTargetBounds,
  normalizeWeeklyRateForGoal,
} from './metabolicAlgo';
import {
  DEFAULT_TEXT_MODELS,
  callOpenRouterWithFallback,
  extractJsonObject,
} from './ai/openRouterClient';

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
// Prompt do sistema — IA Árbitro de Meta (Supervisora do Núcleo Unificado)
// ---------------------------------------------------------------------------

const ARBITER_SYSTEM_PROMPT = `Você é um sistema de controle metabólico de precisão atuando como supervisor clínico de um motor matemático determinístico.
Sua ÚNICA tarefa é decidir se a meta calórica BASE do usuário deve ser ajustada neste ciclo semanal, podendo confirmar, moderar ou vetar a proposta determinística do motor.
Os sinais que você receberá foram calculados deterministicamente — não invente nem recalcule números fora deles.

REGRAS OBRIGATÓRIAS:
1. Só ajuste a meta se a tendência de peso divergir significativamente do objetivo declarado (ou se a meta atual estiver fora do corredor seguro de BMR).
2. O ajuste máximo permitido é ±200 kcal por ciclo. Não proponha delta fora desse intervalo. Se shouldAdjust for false, retorne newTarget igual à meta atual e delta igual a 0.
3. Se o compliance calórico for < 70%, a causa provável é aderência comportamental, não meta errada. Nesse caso, NÃO ajuste — informe o diagnóstico.
4. Estabilidade: em "maintenance", se |tendência semanal| <= 0.10 kg/semana, mantenha a meta. Em "loss" ou "gain", se a tendência já estiver dentro de ±0.10 kg/semana ou 50% da taxa desejada (no sinal correto), mantenha a meta.
5. Justifique em exatamente 2 frases, citando os números específicos que motivaram a decisão.
6. Retorne APENAS JSON válido, sem markdown, sem texto adicional fora do JSON.
7. O usuário recebe crédito líquido de exercício na dieta (netCaloriesBurned do Sync v2, já descontando 1.0 MET basal, ou fallback de 65% em registros manuais legados). O TDEE BASE empírico já desconta esse crédito líquido médio — avalie sempre ajustes sobre a meta BASE (sem exercício).
8. Considere a proporção de dias exatos (pesados) vs. estimados/retrospectivos e a incerteza propagada σ_I. Quando estagnação ou ganho coincidir com fugas alimentares (minor_deviation, off_diet ou binge), trate como desvio comportamental e NÃO reduza a meta base por falsa queda metabólica.`;

// ---------------------------------------------------------------------------
// Construção do prompt de arbitragem
// ---------------------------------------------------------------------------

function buildArbiterPrompt(
  signals: MotorSignals,
  settings: { currentCalorieTarget: number; goal: string; weeklyRate: number },
  bounds: { floor: number; ceiling: number; bmr: number | null },
  recentSummaries: WeekSummary[],
): string {
  const safeSummaries = recentSummaries.slice(0, 3).map((s) => ({
    weekOf: s.weekOf,
    avgCalories: s.avgCalories,
    avgProteinPerKg: s.avgProteinPerKg,
    weightTrendKgPerWeek: s.weightTrendKgPerWeek,
    calorieCompliance: s.calorieCompliance,
    exactDaysCount: s.exactDaysCount,
    estimatedDaysCount: s.estimatedDaysCount,
  }));

  const summaryContext =
    safeSummaries.length > 0
      ? JSON.stringify(safeSummaries, null, 2)
      : 'Sem histórico anterior disponível.';

  const modeSummary =
    `${signals.exactDaysCount} exatos, ${signals.loggingModeCounts.partial_completed} parciais completados, ` +
    `${signals.loggingModeCounts.retrospective_recall} recordatórios IA, ${signals.loggingModeCounts.retrospective_scale} escalas rápidas ` +
    `(dias efetivos ponderados: ${signals.effectiveCalorieDays})`;

  const adherenceEntries = Object.entries(signals.adherenceBreakdown)
    .filter(([, count]) => (count ?? 0) > 0)
    .map(([tier, count]) => `${tier}: ${count}`)
    .join(', ');

  const effectiveWeeklyRate = normalizeWeeklyRateForGoal(settings.goal, settings.weeklyRate);

  return `SINAIS DO MOTOR (calculados deterministicamente — não questione os valores):
- TDEE BASE empírico (EWMA temporal, já descontado eat-back de 65%): ${signals.tdeeEmpirical ?? 'insuficiente'} kcal/dia
- TDEE TOTAL empírico (com exercício): ${signals.tdeeTotalEmpirical ?? 'insuficiente'} kcal/dia
- Proposta determinística do núcleo metabólico: ${signals.recommendedBaseTarget ?? settings.currentCalorieTarget} kcal/dia
- Corredor seguro de caloria prescrita (BMR ${bounds.bmr ?? 'N/D'}): [${bounds.floor}, ${bounds.ceiling}] kcal/dia
- Tendência de peso (EWMA temporal, últimos 7d): ${signals.weightTrendKgPerWeek ?? 'insuficiente'} kg/semana (positivo = ganho, negativo = perda)
- Calorias médias consumidas (média 1/N sem viés MNAR): ${signals.avgCaloriesIn ?? 'insuficiente'} ± ${signals.intakeUncertaintyKcal ?? 0} kcal/dia (σ_I)
- Compliance calórico: ${signals.calorieCompliance}% (dias dentro de ±150 kcal da meta efetiva e sem fuga alimentar)
- Compliance proteico: ${signals.avgProteinPerKg ?? 'insuficiente'} g/kg (referência: ≥1.6 g/kg)
- Qualidade dos dados: ${signals.confidence.toUpperCase()} — ${modeSummary} | ${signals.weightEntriesCount} pesagens nos últimos 14 dias
- Fugas/Escala retrospectiva na janela: ${adherenceEntries || 'nenhum dia retrospectivo'}
- Gasto médio de exercício (dias de treino): ${signals.avgExerciseBurn ?? 'sem dados'} kcal/dia (${signals.trainingDaysCount} dias de treino; eat-back médio: +${signals.avgExerciseEatback ?? 0} kcal/dia)
- Meta calórica BASE atual: ${settings.currentCalorieTarget} kcal/dia
- Objetivo: ${settings.goal} | Taxa semanal efetiva desejada: ${effectiveWeeklyRate} kg/semana

CONTEXTO HISTÓRICO (semanas anteriores):
${summaryContext}

INSTRUÇÃO:
Decida se a meta BASE deve mudar esta semana. Justifique em exatamente 2 frases citando os números.
Retorne APENAS este JSON válido:
{"shouldAdjust": boolean, "newTarget": number, "delta": number, "reasoning": "string"}`;
}

// ---------------------------------------------------------------------------
// parseArbiterResponse — extrai e valida o JSON da resposta da IA (dentro do loop!)
// ---------------------------------------------------------------------------

export function parseArbiterResponse(rawContent: string): AiArbitrationResponse | null {
  const parsed = extractJsonObject(rawContent);
  if (!parsed) return null;

  if (
    typeof parsed.shouldAdjust !== 'boolean' ||
    typeof parsed.newTarget !== 'number' ||
    !Number.isFinite(parsed.newTarget) ||
    typeof parsed.delta !== 'number' ||
    !Number.isFinite(parsed.delta) ||
    typeof parsed.reasoning !== 'string' ||
    parsed.reasoning.trim().length < 10
  ) {
    return null;
  }

  return {
    shouldAdjust: parsed.shouldAdjust,
    newTarget: Math.round(parsed.newTarget),
    delta: Math.round(parsed.delta),
    reasoning: parsed.reasoning.trim(),
  };
}

// ---------------------------------------------------------------------------
// runRecalibration — Portão Semanal Único de Recalibração
// ---------------------------------------------------------------------------

export async function runRecalibration(
  apiKey: string,
  userId: string,
): Promise<{
  result: RecalibrationResult;
  signals: MotorSignals;
  weekSummary: WeekSummary;
}> {
  // 1. Buscar dados isolados por usuário
  const [logs, settings, recentReports] = await Promise.all([
    prisma.dailyLog.findMany({ where: { userId }, orderBy: { date: 'desc' }, take: 28 }),
    prisma.userSettings.findUnique({ where: { userId } }),
    prisma.aiReport.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 3,
      select: { weekSummary: true, createdAt: true },
    }),
  ]);

  if (!settings) throw new Error('[recalibrationService] UserSettings não encontrado.');

  // 2. Calcular sinais determinísticos SEMPRE antes de qualquer gate (nunca falsificar confidence)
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

  // Gate temporal mínimo de 3 dias (protege contra duplo acionamento cron + manual)
  if (settings.lastRecalcAt) {
    const daysSinceLastRecalc = Math.floor(
      (Date.now() - new Date(settings.lastRecalcAt).getTime()) / 86_400_000,
    );
    if (daysSinceLastRecalc < 3) {
      baseResult.reasoning =
        `Meta já foi ajustada há ${daysSinceLastRecalc} dia(s) ` +
        `(motivo: '${settings.recalcReason ?? 'desconhecido'}'). ` +
        `Aguardando mínimo de 3 dias entre ajustes para evitar oscilação.`;
      return { result: baseResult, signals, weekSummary };
    }
  }

  // 3. Dados insuficientes → não chamar IA
  if (signals.confidence === 'low') {
    baseResult.reasoning =
      `Dados insuficientes para recalibração: ${signals.effectiveCalorieDays} dias efetivos ponderados` +
      ` (${signals.exactDaysCount} exatos, ${signals.estimatedDaysCount} estimados) e ${signals.weightEntriesCount} pesagens nos últimos 14 dias.` +
      ` Mínimo necessário: 7 dias efetivos, 4 dias exatos e 4 pesagens. Meta mantida em ${settings.currentCalorieTarget} kcal.`;
    return { result: baseResult, signals, weekSummary };
  }

  // Corredor seguro baseado em BMR/sexo
  const sortedLogs = deduplicateAndSortLogs(logs);
  const latestWeight = [...sortedLogs]
    .reverse()
    .find((l) => typeof l.weight === 'number' && Number.isFinite(l.weight) && l.weight > 0)?.weight ?? null;

  const bounds = getPrescribedTargetBounds({
    age: settings.age,
    height: settings.height,
    gender: settings.gender,
    weightKg: latestWeight,
  });

  // 4. Contexto histórico validado (weekSummaries das últimas 3 semanas — AUD-P3-07)
  const recentSummaries: WeekSummary[] = recentReports
    .map((r) => {
      if (!r.weekSummary || typeof r.weekSummary !== 'object' || Array.isArray(r.weekSummary)) {
        return null;
      }
      const raw = r.weekSummary as Record<string, unknown>;
      if (typeof raw.weekOf !== 'string') return null;
      const rawAdherence =
        raw.adherenceBreakdown && typeof raw.adherenceBreakdown === 'object' && !Array.isArray(raw.adherenceBreakdown)
          ? (raw.adherenceBreakdown as Record<string, unknown>)
          : {};
      const adherenceBreakdown: WeekSummary['adherenceBreakdown'] = {};
      for (const [k, v] of Object.entries(rawAdherence)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          (adherenceBreakdown as Record<string, number>)[k] = v;
        }
      }

      const rawTraining =
        raw.trainingDays && typeof raw.trainingDays === 'object' && !Array.isArray(raw.trainingDays)
          ? (raw.trainingDays as Record<string, unknown>)
          : {};
      const trainingDays: Record<string, number> = {};
      for (const [k, v] of Object.entries(rawTraining)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          trainingDays[k.slice(0, 40)] = v;
        }
      }

      const summary: WeekSummary = {
        weekOf: raw.weekOf.slice(0, 10),
        avgCalories: typeof raw.avgCalories === 'number' && Number.isFinite(raw.avgCalories) ? raw.avgCalories : null,
        avgProteinG: typeof raw.avgProteinG === 'number' && Number.isFinite(raw.avgProteinG) ? raw.avgProteinG : null,
        avgProteinPerKg: typeof raw.avgProteinPerKg === 'number' && Number.isFinite(raw.avgProteinPerKg) ? raw.avgProteinPerKg : null,
        avgSleepHours: typeof raw.avgSleepHours === 'number' && Number.isFinite(raw.avgSleepHours) ? raw.avgSleepHours : null,
        avgWaterMl: typeof raw.avgWaterMl === 'number' && Number.isFinite(raw.avgWaterMl) ? raw.avgWaterMl : null,
        avgStressLevel: typeof raw.avgStressLevel === 'number' && Number.isFinite(raw.avgStressLevel) ? raw.avgStressLevel : null,
        weightTrendKgPerWeek: typeof raw.weightTrendKgPerWeek === 'number' && Number.isFinite(raw.weightTrendKgPerWeek) ? raw.weightTrendKgPerWeek : null,
        calorieCompliance: typeof raw.calorieCompliance === 'number' && Number.isFinite(raw.calorieCompliance) ? raw.calorieCompliance : null,
        exactDaysCount: typeof raw.exactDaysCount === 'number' ? raw.exactDaysCount : 0,
        estimatedDaysCount: typeof raw.estimatedDaysCount === 'number' ? raw.estimatedDaysCount : 0,
        effectiveCalorieDays: typeof raw.effectiveCalorieDays === 'number' ? raw.effectiveCalorieDays : 0,
        adherenceBreakdown,
        trainingDays,
      };
      return summary;
    })
    .filter((s): s is WeekSummary => s !== null);

  // 5. Prompt e chamada à IA com parse/validação DENTRO do loop de fallback
  const userPrompt = buildArbiterPrompt(signals, settings, bounds, recentSummaries);
  let parsed: AiArbitrationResponse;
  try {
    const response = await callOpenRouterWithFallback({
      apiKey,
      models: [process.env.OPENROUTER_MODEL, ...DEFAULT_TEXT_MODELS],
      messages: [
        { role: 'system', content: ARBITER_SYSTEM_PROMPT },
        { role: 'user', content: userPrompt },
      ],
      title: 'Metabolic Tracker Recalibration',
      logTag: 'recalibrationService',
      temperature: 0.1,
      maxTokens: 400,
      jsonMode: true,
      timeoutMs: 20_000,
      parse: parseArbiterResponse,
    });
    parsed = response.data;
  } catch (err) {
    baseResult.reasoning = `Falha na chamada à IA árbitro: ${String(err).slice(0, 180)}. Meta mantida.`;
    return { result: baseResult, signals, weekSummary };
  }

  const result: RecalibrationResult = {
    ...baseResult,
    shouldAdjust: parsed.shouldAdjust,
    reasoning: parsed.reasoning,
  };

  // Se a IA decidiu NÃO ajustar, preserva o raciocínio clínico sem exigir validação de newTarget
  if (!parsed.shouldAdjust) {
    result.shouldAdjust = false;
    result.newTarget = settings.currentCalorieTarget;
    result.delta = 0;
    return { result, signals, weekSummary };
  }

  // 6. Validação aritmética server-side (com resolução de deadlock para alvos legados fora de bounds)
  const proposedTarget = Math.round(parsed.newTarget);
  const actualDelta = proposedTarget - settings.currentCalorieTarget;

  // No-op com shouldAdjust: true e delta === 0 não grava no banco nem reporta applied: true
  if (actualDelta === 0) {
    result.shouldAdjust = false;
    result.newTarget = settings.currentCalorieTarget;
    result.delta = 0;
    return { result, signals, weekSummary };
  }

  const isWithinMaxShift = Math.abs(actualDelta) <= MAX_CYCLE_SHIFT_KCAL;
  const isDeltaConsistent =
    Math.abs(actualDelta - parsed.delta) <= 10 &&
    (parsed.delta === 0 || Math.sign(actualDelta) === Math.sign(parsed.delta));

  // Permite convergir passo-a-passo na direção do corredor [floor, ceiling] se o valor atual estiver fora
  const isInsideCorridor = proposedTarget >= bounds.floor && proposedTarget <= bounds.ceiling;
  const isConvergingTowardCorridor =
    (settings.currentCalorieTarget < bounds.floor &&
      proposedTarget > settings.currentCalorieTarget &&
      proposedTarget <= bounds.ceiling) ||
    (settings.currentCalorieTarget > bounds.ceiling &&
      proposedTarget < settings.currentCalorieTarget &&
      proposedTarget >= bounds.floor);

  const isValidRange = isInsideCorridor || isConvergingTowardCorridor;

  if (!isValidRange || !isWithinMaxShift || !isDeltaConsistent) {
    console.warn('[recalibrationService] Validação aritmética falhou:', {
      proposedTarget,
      proposedDelta: parsed.delta,
      actualDelta,
      bounds,
      isValidRange,
      isWithinMaxShift,
      isDeltaConsistent,
    });
    result.shouldAdjust = false;
    result.newTarget = settings.currentCalorieTarget;
    result.delta = 0;
    result.reasoning =
      `Proposta da IA (${proposedTarget} kcal, delta ${parsed.delta}) não passou na validação` +
      ` aritmética do servidor (corredor [${bounds.floor}, ${bounds.ceiling}], máx ±${MAX_CYCLE_SHIFT_KCAL}).` +
      ` Meta mantida em ${settings.currentCalorieTarget} kcal.`;
    return { result, signals, weekSummary };
  }

  result.newTarget = proposedTarget;
  result.delta = actualDelta; // Delta autoritativo (calculado server-side)

  // 7. Aplicar ajuste real atomicamente com trilha TargetHistory
  const appliedDate = new Date();
  await prisma.$transaction([
    prisma.userSettings.update({
      where: { userId },
      data: {
        currentCalorieTarget: result.newTarget,
        previousCalorieTarget: settings.currentCalorieTarget,
        lastRecalcAt: appliedDate,
        recalcReason: 'ai_decision',
      },
    }),
    prisma.targetHistory.create({
      data: {
        userId,
        previousTarget: settings.currentCalorieTarget,
        newTarget: result.newTarget,
        delta: result.delta,
        reason: 'ai_decision',
        goal: settings.goal,
        weeklyRate: settings.weeklyRate,
        reasoning: result.reasoning.slice(0, 1000),
      },
    }),
  ]);

  result.applied = true;
  result.appliedAt = appliedDate.toISOString();
  console.log(
    `[recalibrationService] Meta ajustada pela IA: ${settings.currentCalorieTarget} → ${result.newTarget} kcal` +
      ` (${result.delta > 0 ? '+' : ''}${result.delta} kcal)`,
  );

  return { result, signals, weekSummary };
}
