// ---------------------------------------------------------------------------
// Configurações, tipos e cálculos puros do Sistema de Registro Retrospectivo.
// Compartilhado entre motor determinístico, APIs e componentes de UI.
// ---------------------------------------------------------------------------

export type LoggingMode =
  | 'tracked'
  | 'vision_estimated'
  | 'partial_completed'
  | 'retrospective_recall'
  | 'retrospective_scale'
  | 'untracked';

export type AdherenceTier =
  | 'below'
  | 'on_target'
  | 'minor_deviation'
  | 'off_diet'
  | 'binge';

export type ProteinTier = 'low' | 'normal' | 'high';

export interface AdherenceScaleConfig {
  caloriesPct: Record<AdherenceTier, number>;
  proteinFactor: Record<ProteinTier, number>;
}

export interface RecallBreakdownItem {
  name: string;
  estimatedPortion?: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

export interface DietaryRecallEstimate {
  items: RecallBreakdownItem[];
  totals: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
    minCalories: number;
    maxCalories: number;
  };
  scaleAlignment: 'aligned' | 'text_lower_than_scale' | 'text_higher_than_scale';
  alignmentNote?: string;
}

export const DEFAULT_ADHERENCE_SCALE_CONFIG: AdherenceScaleConfig = {
  caloriesPct: {
    below: -20,
    on_target: 0,
    minor_deviation: 20,
    off_diet: 50,
    binge: 100,
  },
  proteinFactor: {
    low: 0.65,
    normal: 1.0,
    high: 1.3,
  },
};

export const LOGGING_MODE_WEIGHTS: Record<LoggingMode, number> = {
  tracked: 1.0,
  vision_estimated: 0.7,
  partial_completed: 0.75,
  retrospective_recall: 0.65,
  retrospective_scale: 0.4,
  untracked: 0.0,
};

export const ADHERENCE_TIERS: ReadonlyArray<{
  value: AdherenceTier;
  label: string;
  shortLabel: string;
  emoji: string;
  description: string;
  uncertaintyPct: number;
  accent: 'sky' | 'emerald' | 'amber' | 'orange' | 'rose';
}> = [
  {
    value: 'below',
    label: 'Abaixo da meta',
    shortLabel: 'Abaixo',
    emoji: '🥗',
    description: 'Dia corrido, menos apetite ou pulou refeição',
    uncertaintyPct: 0.15,
    accent: 'sky',
  },
  {
    value: 'on_target',
    label: 'Na linha / OK',
    shortLabel: 'Na linha',
    emoji: '✅',
    description: 'Alimentos habituais da rotina, sem pesagem exata',
    uncertaintyPct: 0.12,
    accent: 'emerald',
  },
  {
    value: 'minor_deviation',
    label: 'Leve desvio',
    shortLabel: 'Leve desvio',
    emoji: '🍪',
    description: 'Sobremesa, lanche extra ou refeição um pouco mais calórica',
    uncertaintyPct: 0.15,
    accent: 'amber',
  },
  {
    value: 'off_diet',
    label: 'Refeição livre',
    shortLabel: 'Ref. livre',
    emoji: '🍕',
    description: 'Refeição fora do plano (pizza, hambúrguer, bebida)',
    uncertaintyPct: 0.18,
    accent: 'orange',
  },
  {
    value: 'binge',
    label: 'Superávit alto / Evento',
    shortLabel: 'Evento',
    emoji: '🎉',
    description: 'Rodízio, festa, churrasco ou várias refeições livres no dia',
    uncertaintyPct: 0.2,
    accent: 'rose',
  },
];

export const PROTEIN_TIERS: ReadonlyArray<{
  value: ProteinTier;
  label: string;
  hint: string;
}> = [
  { value: 'low', label: 'Baixa', hint: 'Mais carbo/gordura (ex.: pizza, doces)' },
  { value: 'normal', label: 'Normal', hint: 'Próximo ao seu padrão diário' },
  { value: 'high', label: 'Alta', hint: 'Muita carne/ovos/whey (ex.: churrasco)' },
];

export const LOGGING_MODE_META: Record<
  LoggingMode,
  { label: string; shortLabel: string; isEstimated: boolean }
> = {
  tracked: { label: 'Pesado', shortLabel: 'Pesado', isEstimated: false },
  vision_estimated: { label: 'Foto IA', shortLabel: 'Foto IA', isEstimated: true },
  partial_completed: { label: 'Parcial + Estimado', shortLabel: 'Parcial', isEstimated: true },
  retrospective_recall: { label: 'Recordatório IA', shortLabel: 'IA', isEstimated: true },
  retrospective_scale: { label: 'Escala Rápida', shortLabel: 'Escala', isEstimated: true },
  untracked: { label: 'Sem registro', shortLabel: 'Vazio', isEstimated: false },
};

const VALID_LOGGING_MODES = new Set<string>([
  'tracked',
  'vision_estimated',
  'partial_completed',
  'retrospective_recall',
  'retrospective_scale',
  'untracked',
]);

const VALID_ADHERENCE_TIERS = new Set<string>([
  'below',
  'on_target',
  'minor_deviation',
  'off_diet',
  'binge',
]);

const VALID_PROTEIN_TIERS = new Set<string>(['low', 'normal', 'high']);

export function normalizeLoggingMode(mode?: string | null): LoggingMode {
  if (mode && VALID_LOGGING_MODES.has(mode)) {
    return mode as LoggingMode;
  }
  return 'tracked';
}

export function normalizeAdherenceTier(tier?: string | null): AdherenceTier | null {
  if (tier && VALID_ADHERENCE_TIERS.has(tier)) {
    return tier as AdherenceTier;
  }
  return null;
}

export function normalizeProteinTier(tier?: string | null): ProteinTier | null {
  if (tier && VALID_PROTEIN_TIERS.has(tier)) {
    return tier as ProteinTier;
  }
  return null;
}

export function isEstimatedLoggingMode(mode?: string | null): boolean {
  const normalized = normalizeLoggingMode(mode);
  return LOGGING_MODE_META[normalized].isEstimated;
}

/**
 * Peso dinâmico para dias parciais (AUD-P2-09): interpola proporcionalmente entre
 * a fração pesada (peso 1.0) e a parcela estimada restante (0.65 com IA ou 0.40 na escala).
 */
export function computeDynamicPartialWeight(
  totalCalories: number | null | undefined,
  retrospectiveCalories: number | null | undefined,
  hasRecallText = false,
): number {
  const total = typeof totalCalories === 'number' && Number.isFinite(totalCalories) ? totalCalories : 0;
  const retro = typeof retrospectiveCalories === 'number' && Number.isFinite(retrospectiveCalories) ? Math.max(0, retrospectiveCalories) : 0;
  if (total <= 0) return LOGGING_MODE_WEIGHTS.partial_completed;
  const trackedFraction = Math.max(0, Math.min(1, (total - retro) / total));
  const estimatedWeight = hasRecallText
    ? LOGGING_MODE_WEIGHTS.retrospective_recall
    : LOGGING_MODE_WEIGHTS.retrospective_scale;
  return parseFloat((trackedFraction * 1.0 + (1 - trackedFraction) * estimatedWeight).toFixed(2));
}

export function getLoggingModeWeight(
  mode?: string | null,
  hasCalories = true,
  context?: { totalCalories?: number | null; retrospectiveCalories?: number | null; hasRecallText?: boolean },
): number {
  if (!hasCalories) return 0;
  const normalized = normalizeLoggingMode(mode);
  if (normalized === 'partial_completed' && context) {
    return computeDynamicPartialWeight(
      context.totalCalories,
      context.retrospectiveCalories,
      Boolean(context.hasRecallText),
    );
  }
  return LOGGING_MODE_WEIGHTS[normalized];
}

/**
 * Normaliza a configuração JSON do banco com fallback seguro para os defaults.
 * Aceita fator 0 (jejum / proteína zero — AUD-P3-08).
 */
export function normalizeAdherenceScaleConfig(raw: unknown): AdherenceScaleConfig {
  const base = DEFAULT_ADHERENCE_SCALE_CONFIG;
  if (!raw || typeof raw !== 'object') {
    return {
      caloriesPct: { ...base.caloriesPct },
      proteinFactor: { ...base.proteinFactor },
    };
  }

  const obj = raw as {
    caloriesPct?: Partial<Record<AdherenceTier, unknown>>;
    proteinFactor?: Partial<Record<ProteinTier, unknown>>;
  };

  const parsePct = (val: unknown, fallback: number) => {
    const n = Number(val);
    return Number.isFinite(n) ? Math.round(n) : fallback;
  };

  const parseFactor = (val: unknown, fallback: number) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 && n <= 3 ? parseFloat(n.toFixed(2)) : fallback;
  };

  return {
    caloriesPct: {
      below: parsePct(obj.caloriesPct?.below, base.caloriesPct.below),
      on_target: parsePct(obj.caloriesPct?.on_target, base.caloriesPct.on_target),
      minor_deviation: parsePct(obj.caloriesPct?.minor_deviation, base.caloriesPct.minor_deviation),
      off_diet: parsePct(obj.caloriesPct?.off_diet, base.caloriesPct.off_diet),
      binge: parsePct(obj.caloriesPct?.binge, base.caloriesPct.binge),
    },
    proteinFactor: {
      low: parseFactor(obj.proteinFactor?.low, base.proteinFactor.low),
      normal: parseFactor(obj.proteinFactor?.normal, base.proteinFactor.normal),
      high: parseFactor(obj.proteinFactor?.high, base.proteinFactor.high),
    },
  };
}

/**
 * Calcula a estimativa calórica e proteica a partir da escala qualitativa.
 * Não aplica travas/clamping artificiais na ingestão diária.
 */
export function computeScaleEstimate(params: {
  baseCalorieTarget: number;
  caloriesBurned?: number | null;
  eatbackFactor?: number;
  adherenceTier: AdherenceTier;
  proteinTier?: ProteinTier | null;
  baselineProteinG?: number | null;
  userWeightKg?: number | null;
  scaleConfig?: AdherenceScaleConfig | null;
}): {
  effectiveTarget: number;
  estimatedCalories: number;
  minCalories: number;
  maxCalories: number;
  estimatedProtein: number;
  pctOffset: number;
} {
  const eatback = params.eatbackFactor ?? 0.65;
  const config = normalizeAdherenceScaleConfig(params.scaleConfig);
  const exerciseBonus = Math.round((params.caloriesBurned ?? 0) * eatback);
  const effectiveTarget = params.baseCalorieTarget + exerciseBonus;

  const pctOffset = config.caloriesPct[params.adherenceTier];
  const estimatedCalories = Math.max(0, Math.round(effectiveTarget * (1 + pctOffset / 100)));

  const tierMeta = ADHERENCE_TIERS.find((t) => t.value === params.adherenceTier);
  const uncertainty = tierMeta?.uncertaintyPct ?? 0.15;
  const minCalories = Math.max(0, Math.round(estimatedCalories * (1 - uncertainty)));
  const maxCalories = Math.round(estimatedCalories * (1 + uncertainty));

  const resolvedProteinBase =
    params.baselineProteinG && params.baselineProteinG > 0
      ? params.baselineProteinG
      : params.userWeightKg && params.userWeightKg > 0
        ? Math.round(params.userWeightKg * 1.8)
        : 140;

  // Se o usuário não marcou explicitamente proteína, aplica defaults realistas por tier (AUD-P2-09)
  const effectiveProteinTier: ProteinTier = params.proteinTier ?? 'normal';
  let proteinMultiplier = config.proteinFactor[effectiveProteinTier];
  if (!params.proteinTier) {
    if (params.adherenceTier === 'below') proteinMultiplier = 0.85;
    else if (params.adherenceTier === 'off_diet') proteinMultiplier = 0.85;
    else if (params.adherenceTier === 'binge') proteinMultiplier = 0.8;
  }

  const estimatedProtein = Math.max(0, Math.round(resolvedProteinBase * proteinMultiplier));

  return {
    effectiveTarget,
    estimatedCalories,
    minCalories,
    maxCalories,
    estimatedProtein,
    pctOffset,
  };
}

export function getAdherenceTierMeta(tier?: string | null) {
  const normalized = normalizeAdherenceTier(tier);
  if (!normalized) return null;
  return ADHERENCE_TIERS.find((t) => t.value === normalized) ?? null;
}

export function isOffDietTier(tier?: string | null): boolean {
  const normalized = normalizeAdherenceTier(tier);
  return normalized === 'minor_deviation' || normalized === 'off_diet' || normalized === 'binge';
}

export function isHeavyOffDietTier(tier?: string | null): boolean {
  const normalized = normalizeAdherenceTier(tier);
  return normalized === 'off_diet' || normalized === 'binge';
}
