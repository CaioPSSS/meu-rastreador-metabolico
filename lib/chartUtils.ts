import {
  getLocalISODate,
  getYesterdayLocalISODate,
  isValidCalendarISODate,
  shiftISODate,
} from './dateUtils';

// ---------------------------------------------------------------------------
// Utilitários e constantes clínicas compartilhados pelos componentes de UI.
// NÃO importar de metabolicAlgo.ts (motor isolado) — manter essa separação.
// ---------------------------------------------------------------------------

// ── Constantes Clínicas ──────────────────────────────────────────────────────

/** Meta de sono saudável em horas */
export const SLEEP_TARGET_H = 8;

/** Meta de hidratação diária em ml */
export const WATER_TARGET_ML = 3000;

/** Ingestão mínima de proteína para preservar massa magra (g/kg) */
export const PROTEIN_MIN_PER_KG = 1.6;

/** kcal por kg de tecido — unificado com o motor metabólico (7700 kcal/kg) */
export const ENERGY_PER_KG_MIXED = 7700;

/** Margem de compliance calórico (±kcal da meta = "no alvo") */
export const CALORIE_COMPLIANCE_MARGIN = 150;

// ── Funções matemáticas ──────────────────────────────────────────────────────

/** Média de um array de números. Retorna 0 se vazio. */
export function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/** Limita um valor ao intervalo [min, max]. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Normaliza um score para [0, 100]. */
export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp(Math.round(value), 0, 100);
}

// ── Formatação de Datas ──────────────────────────────────────────────────────

const DAY_LABELS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

/**
 * Formata uma data ISO (`'2026-07-15'`) como `'Ter, 15/07'`.
 * Usa UTC para evitar off-by-one de fuso horário.
 */
export function formatDateBR(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const day = DAY_LABELS[d.getUTCDay()];
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${day}, ${dd}/${mm}`;
}

/**
 * Formata uma data ISO para exibição curta nos tooltips dos gráficos: `'15/07'`.
 */
export function formatDateShort(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}`;
}

// ── Streak de Registro ───────────────────────────────────────────────────────

/**
 * Calcula quantos dias consecutivos há logs registrados até hoje/ontem (BRT),
 * deduplicando datas e ignorando eventuais datas futuras.
 */
export function calcStreak(logs: Array<{ date: string }>, now: Date = new Date()): number {
  if (logs.length === 0) return 0;

  const todayIso = getLocalISODate(now);
  const yesterdayIso = getYesterdayLocalISODate(now);

  // Deduplica e ignora datas futuras ou inválidas
  const dateSet = new Set<string>();
  for (const log of logs) {
    if (typeof log.date === 'string' && isValidCalendarISODate(log.date) && log.date <= todayIso) {
      dateSet.add(log.date);
    }
  }

  let cursor: string;
  if (dateSet.has(todayIso)) {
    cursor = todayIso;
  } else if (dateSet.has(yesterdayIso)) {
    cursor = yesterdayIso;
  } else {
    return 0;
  }

  let streak = 0;
  while (dateSet.has(cursor)) {
    streak++;
    cursor = shiftISODate(cursor, -1);
  }

  return streak;
}

// ── EWMA para gráficos (independente do motor) ───────────────────────────────

/**
 * Calcula a série EMA para um array de valores nulos ou numéricos.
 * Mantém o valor anterior quando encontra null (forward-fill).
 */
export function calculateEMAForChart(
  values: Array<number | null>,
  period = 7,
): Array<number | null> {
  const safePeriod = Number.isFinite(period) && period >= 1 ? period : 7;
  const alpha = 2 / (safePeriod + 1);
  const ema: Array<number | null> = [];
  let prev: number | null = null;

  for (const v of values) {
    if (v === null || !Number.isFinite(v)) {
      ema.push(prev);
      continue;
    }
    prev = prev === null ? v : prev + alpha * (v - prev);
    ema.push(parseFloat(prev.toFixed(2)));
  }

  return ema;
}

/**
 * Calcula a inclinação EWMA temporal (kg/dia) para uso na projeção dos gráficos.
 * Consistente com o motor metabólico (decaimento contínuo α(Δt), τ = 4.48d).
 */
export function calcEWMASlopeForChart(
  weightPoints: Array<{ date: string; value: number }>,
  tauDays = 4.48,
): number {
  const safeTau = Number.isFinite(tauDays) && tauDays > 0 ? tauDays : 4.48;

  // Deduplica por data válida e ordena cronologicamente
  const byDate = new Map<string, number>();
  for (const pt of weightPoints) {
    if (
      typeof pt.date === 'string' &&
      isValidCalendarISODate(pt.date) &&
      typeof pt.value === 'number' &&
      Number.isFinite(pt.value) &&
      pt.value > 0
    ) {
      byDate.set(pt.date, pt.value);
    }
  }

  const sorted = Array.from(byDate.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => ({ date, ms: Date.parse(`${date}T00:00:00Z`), value }));

  if (sorted.length < 2) return 0;

  const ewmaSeries: Array<{ date: string; ms: number; ewma: number }> = [];
  let ewma = sorted[0].value;
  ewmaSeries.push({ date: sorted[0].date, ms: sorted[0].ms, ewma });

  for (let i = 1; i < sorted.length; i++) {
    const dt = Math.max(1, Math.round((sorted[i].ms - sorted[i - 1].ms) / 86_400_000));
    const alpha = 1 - Math.exp(-dt / safeTau);
    ewma = alpha * sorted[i].value + (1 - alpha) * ewma;
    ewmaSeries.push({ date: sorted[i].date, ms: sorted[i].ms, ewma });
  }

  const latestPoint = ewmaSeries[ewmaSeries.length - 1];
  const targetRefMs = latestPoint.ms - 7 * 86_400_000;

  let refPoint = ewmaSeries[0];
  let minDiff = Math.abs(refPoint.ms - targetRefMs);

  for (let i = 0; i < ewmaSeries.length - 1; i++) {
    const pt = ewmaSeries[i];
    const diff = Math.abs(pt.ms - targetRefMs);
    if (diff <= minDiff) {
      minDiff = diff;
      refPoint = pt;
    }
  }

  const actualDays = Math.round((latestPoint.ms - refPoint.ms) / 86_400_000);
  if (actualDays <= 0) return 0;

  const slope = (latestPoint.ewma - refPoint.ewma) / actualDays;
  return Number.isFinite(slope) ? slope : 0;
}
