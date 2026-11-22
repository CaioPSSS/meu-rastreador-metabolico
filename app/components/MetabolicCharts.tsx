'use client';

import { memo, useMemo, useState } from 'react';
import {
  LineChart, Line, ComposedChart, Area, Bar, Cell, XAxis, YAxis,
  CartesianGrid, Tooltip, Legend, ResponsiveContainer,
  PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar, RadarChart, ReferenceLine
} from 'recharts';
import { Flame, TrendingDown, TrendingUp, Droplets, Heart, Calendar } from 'lucide-react';
import { Log, Settings } from '@/app/hooks/useMetabolicData';
import { EXERCISE_EATBACK_FACTOR, normalizeWeeklyRateForGoal } from '@/lib/metabolicAlgo';
import {
  average, calcEWMASlopeForChart, calculateEMAForChart, clampScore,
  formatDateShort, ENERGY_PER_KG_MIXED, SLEEP_TARGET_H, WATER_TARGET_ML
} from '@/lib/chartUtils';
import {
  LOGGING_MODE_META,
  getAdherenceTierMeta,
  isEstimatedLoggingMode,
  normalizeLoggingMode,
} from '@/lib/retrospectiveConfig';

interface MetabolicChartsProps {
  logs: Log[];
  settings: Settings;
}

interface ChartPointMeta {
  isEstimated?: boolean;
  sourceLabel?: string;
  adherenceLabel?: string | null;
  estimatedRange?: string | null;
}

interface TooltipPayloadEntry {
  name?: string;
  value?: number | string;
  color?: string;
  payload?: ChartPointMeta;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: TooltipPayloadEntry[];
  label?: string;
}

function CustomTooltip({ active, payload, label }: CustomTooltipProps) {
  if (active && payload && payload.length) {
    const meta = payload[0]?.payload;
    return (
      <div className="bg-slate-900/95 border border-slate-700 p-3 rounded-xl shadow-xl backdrop-blur-md space-y-1.5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-slate-300 font-semibold text-sm">{label}</p>
          {meta?.isEstimated && meta.sourceLabel && (
            <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/40 text-amber-200 font-semibold">
              {meta.sourceLabel}
            </span>
          )}
        </div>
        {payload.map((entry, index) => (
          <div key={index} className="flex items-center gap-2 text-sm">
            <div className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
            <span className="text-slate-400">{entry.name}:</span>
            <span className="font-medium text-white">
              {meta?.isEstimated && (entry.name === 'Kcal Consumida' || entry.name === 'Proteína (g)' || entry.name === 'Déficit Diário')
                ? `~${entry.value}`
                : entry.value}
            </span>
          </div>
        ))}
        {meta?.adherenceLabel && (
          <p className="text-[11px] text-amber-200/90 pt-1 border-t border-slate-800">
            Aderência: {meta.adherenceLabel}
          </p>
        )}
        {meta?.estimatedRange && (
          <p className="text-[11px] text-slate-400">
            Faixa estimada: {meta.estimatedRange}
          </p>
        )}
      </div>
    );
  }
  return null;
}

const TIME_WINDOWS: ReadonlyArray<7 | 14 | 30> = [7, 14, 30];
const UNIFIED_PROTEIN_TARGET_PER_KG = 1.8;

const MetabolicCharts = memo(function MetabolicCharts({ logs, settings }: MetabolicChartsProps) {
  const [timeWindow, setTimeWindow] = useState<7 | 14 | 30>(14);

  const computed = useMemo(() => {
    const orderedLogs = [...logs].reverse(); // cronológico: antigo -> recente
    const recentLogs = orderedLogs.slice(-timeWindow);

    // ── 1. Tendência Preditiva de Peso (EWMA) ────────────────────────────────
    const weightValues = orderedLogs.map((log) => (typeof log.weight === 'number' ? log.weight : null));
    const emaSeries = calculateEMAForChart(weightValues, 7);

    const weightPoints = orderedLogs
      .filter((log): log is Log & { weight: number } => typeof log.weight === 'number')
      .slice(-timeWindow)
      .map((log) => ({ date: log.date, value: log.weight }));

    const slopeKgPerDay = calcEWMASlopeForChart(weightPoints);
    const lastLogWithWeight = weightPoints[weightPoints.length - 1];

    const dateIndexMap = new Map<string, number>();
    orderedLogs.forEach((l, idx) => dateIndexMap.set(l.date, idx));

    const predictiveData: Array<{
      data: string;
      'Peso Real': number | null;
      'Peso EWMA': number | null;
      'Projeção de Peso': number | null;
    }> = recentLogs.map((log) => {
      const origIndex = dateIndexMap.get(log.date) ?? -1;
      return {
        data: formatDateShort(log.date),
        'Peso Real': log.weight,
        'Peso EWMA': origIndex >= 0 ? emaSeries[origIndex] : null,
        'Projeção de Peso': null,
      };
    });

    if (lastLogWithWeight && slopeKgPerDay !== 0) {
      const projectionDays = 14;
      const lastRealIndex = dateIndexMap.get(lastLogWithWeight.date) ?? -1;
      let lastProjected = (lastRealIndex >= 0 ? emaSeries[lastRealIndex] : null) ?? lastLogWithWeight.value;

      for (let day = 1; day <= projectionDays; day++) {
        lastProjected = parseFloat((lastProjected + slopeKgPerDay).toFixed(2));
        predictiveData.push({
          data: `+${day}d`,
          'Peso Real': null,
          'Peso EWMA': null,
          'Projeção de Peso': lastProjected,
        });
      }
    }

    // ── 2. Balanço Energético Real (vs TDEE de Manutenção — AUD-P1-08) ───────
    // Deriva o TDEE base de manutenção a partir da meta prescrita e taxa semanal configurada
    // (meta = TDEE_base + rate*7700/7 => TDEE_base = meta - rate*7700/7).
    const effectiveRate = normalizeWeeklyRateForGoal(settings.goal, settings.weeklyRate);
    const plannedDailyDelta = Math.round((effectiveRate * ENERGY_PER_KG_MIXED) / 7);
    const impliedBaseTdee = Math.max(1200, settings.currentCalorieTarget - plannedDailyDelta);

    const { deficitData, totalDeficit } = recentLogs.reduce<{
      deficitData: Array<{
        date: string;
        'Déficit Diário': number;
        'Acúmulo Termodinâmico': number;
        isEstimated: boolean;
        sourceLabel: string;
        adherenceLabel: string | null;
        estimatedRange: string | null;
      }>;
      totalDeficit: number;
    }>(
      (acc, log) => {
        const mode = normalizeLoggingMode(log.loggingMode);
        const isEstimated = isEstimatedLoggingMode(mode);
        const adherenceMeta = getAdherenceTierMeta(log.adherenceTier);
        const exerciseBurn = Math.round(log.caloriesBurned ?? 0);
        const estimatedDayTdee = impliedBaseTdee + exerciseBurn;
        const deficit =
          log.caloriesConsumed !== null ? Math.round(estimatedDayTdee - log.caloriesConsumed) : 0;
        const nextTotal = acc.totalDeficit + deficit;
        acc.deficitData.push({
          date: formatDateShort(log.date),
          'Déficit Diário': deficit,
          'Acúmulo Termodinâmico': parseFloat(nextTotal.toFixed(0)),
          isEstimated,
          sourceLabel: LOGGING_MODE_META[mode].label,
          adherenceLabel: adherenceMeta ? `${adherenceMeta.emoji} ${adherenceMeta.label}` : null,
          estimatedRange:
            log.retrospectiveCaloriesMin != null && log.retrospectiveCaloriesMax != null
              ? `${log.retrospectiveCaloriesMin}–${log.retrospectiveCaloriesMax} kcal`
              : null,
        });
        acc.totalDeficit = nextTotal;
        return acc;
      },
      { deficitData: [], totalDeficit: 0 },
    );

    // Equivalente energético em massa (7700 kcal/kg unificado)
    const estimatedMassDeltaKg = parseFloat((totalDeficit / ENERGY_PER_KG_MIXED).toFixed(2));

    // ── 3. Radar de Recuperação (Últimos 7 dias — MAE diário sem falsos 100%) ─
    const recoveryWindow = orderedLogs.slice(-7);
    const sleepValues = recoveryWindow.map((l) => l.sleepHours).filter((v): v is number => v !== null);
    const waterValues = recoveryWindow.map((l) => l.waterIntake).filter((v): v is number => v !== null);
    const stressValues = recoveryWindow.map((l) => l.stressLevel).filter((v): v is number => v !== null);
    const logsWithCalories7d = recoveryWindow.filter(
      (l): l is Log & { caloriesConsumed: number } => l.caloriesConsumed !== null,
    );

    const sleepScore = sleepValues.length ? clampScore((average(sleepValues) / SLEEP_TARGET_H) * 100) : 50;
    const waterScore = waterValues.length ? clampScore((average(waterValues) / WATER_TARGET_ML) * 100) : 50;
    const stressScore = stressValues.length ? clampScore(100 - (average(stressValues) - 1) * 20) : 50;

    let adherenceScore = 50;
    if (logsWithCalories7d.length > 0) {
      // Erro absoluto médio diário (impede que 1000 kcal + 3000 kcal gere falso 100% — AUD-P2-12)
      const dailyErrors = logsWithCalories7d.map((l) => {
        const dayTarget = Math.max(
          1,
          settings.currentCalorieTarget + Math.round((l.caloriesBurned ?? 0) * EXERCISE_EATBACK_FACTOR),
        );
        return Math.abs(l.caloriesConsumed - dayTarget) / dayTarget;
      });
      adherenceScore = clampScore(100 - average(dailyErrors) * 100);
    }

    const recoveryScore = Math.round((sleepScore + waterScore + stressScore + adherenceScore) / 4);

    const radarData = [
      { subject: 'Sono', score: sleepScore },
      { subject: 'Hidratação', score: waterScore },
      { subject: 'Estresse', score: stressScore },
      { subject: 'Aderência', score: adherenceScore },
    ];

    // ── 4. Macros Semanal (Calorias vs Proteína) ─────────────────────────────
    const latestWeight = lastLogWithWeight?.value ?? 70;
    const targetProtein = Math.round(latestWeight * UNIFIED_PROTEIN_TARGET_PER_KG);

    const macrosData = recentLogs.map((log) => {
      const mode = normalizeLoggingMode(log.loggingMode);
      const isEstimated = isEstimatedLoggingMode(mode);
      const adherenceMeta = getAdherenceTierMeta(log.adherenceTier);
      return {
        date: formatDateShort(log.date),
        'Kcal Consumida': log.caloriesConsumed ?? 0,
        'Proteína (g)': log.proteinConsumed ?? 0,
        isEstimated,
        sourceLabel: LOGGING_MODE_META[mode].label,
        adherenceLabel: adherenceMeta ? `${adherenceMeta.emoji} ${adherenceMeta.label}` : null,
        estimatedRange:
          log.retrospectiveCaloriesMin != null && log.retrospectiveCaloriesMax != null
            ? `${log.retrospectiveCaloriesMin}–${log.retrospectiveCaloriesMax} kcal`
            : null,
      };
    });

    // ── 5. Tendência de Cintura ──────────────────────────────────────────────
    const waistValues = orderedLogs.map((l) =>
      typeof l.waistCircumference === 'number' ? l.waistCircumference : null,
    );
    const waistEma = calculateEMAForChart(waistValues, 5);
    const waistData = recentLogs.map((log) => {
      const origIndex = dateIndexMap.get(log.date) ?? -1;
      return {
        date: formatDateShort(log.date),
        'Cintura Real': log.waistCircumference,
        'Cintura Tendência': origIndex >= 0 ? waistEma[origIndex] : null,
      };
    });
    const hasWaistData = waistValues.filter((v) => v !== null).length >= 3;

    // ── Variação de Peso KPI (7 dias reais por data) ─────────────────────────
    const validWeights = orderedLogs.filter((l): l is Log & { weight: number } => typeof l.weight === 'number');
    let weightChange7d: number | null = null;
    if (validWeights.length >= 2) {
      const lastW = validWeights[validWeights.length - 1];
      const lastDateMs = new Date(`${lastW.date}T12:00:00Z`).getTime();
      const targetPrevMs = lastDateMs - 7 * 86_400_000;

      let prevW = validWeights[0];
      let minDiff = Math.abs(new Date(`${prevW.date}T12:00:00Z`).getTime() - targetPrevMs);

      for (let i = 0; i < validWeights.length - 1; i++) {
        const candidate = validWeights[i];
        const diff = Math.abs(new Date(`${candidate.date}T12:00:00Z`).getTime() - targetPrevMs);
        if (diff <= minDiff) {
          minDiff = diff;
          prevW = candidate;
        }
      }

      weightChange7d = parseFloat((lastW.weight - prevW.weight).toFixed(1));
    }

    return {
      predictiveData,
      deficitData,
      estimatedMassDeltaKg,
      recoveryScore,
      radarData,
      targetProtein,
      macrosData,
      waistData,
      hasWaistData,
      weightChange7d,
    };
  }, [logs, settings.currentCalorieTarget, settings.goal, settings.weeklyRate, timeWindow]);

  const {
    predictiveData,
    deficitData,
    estimatedMassDeltaKg,
    recoveryScore,
    radarData,
    targetProtein,
    macrosData,
    waistData,
    hasWaistData,
    weightChange7d,
  } = computed;

  const isWeightFavorable =
    weightChange7d === null
      ? true
      : settings.goal === 'gain'
        ? weightChange7d >= 0
        : settings.goal === 'maintenance'
          ? Math.abs(weightChange7d) <= 0.4
          : weightChange7d <= 0;

  return (
    <div className="space-y-6">

      {/* ── KPI Cards (Glassmorphism) ───────────────────────────────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {/* Card 1: Meta */}
        <div className="glass-card p-5 group hover:border-emerald-500/40">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[10px] uppercase text-slate-400 tracking-widest font-semibold">Meta Calórica Base</p>
              <p className="mt-2 text-3xl font-black text-emerald-400 drop-shadow-[0_0_8px_rgba(52,211,153,0.3)]">
                {settings.currentCalorieTarget}
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-emerald-500/10 text-emerald-400 group-hover:scale-110 transition-transform">
              <Flame className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-400 font-medium">Motor adaptativo ativo (+65% treino)</p>
        </div>

        {/* Card 2: Peso 7d (cores adaptadas ao objetivo loss / maintenance / gain) */}
        <div className={`glass-card p-5 group ${isWeightFavorable ? 'hover:border-sky-500/40' : 'hover:border-rose-500/40'}`}>
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[10px] uppercase text-slate-400 tracking-widest font-semibold">Peso (Últ. 7 dias)</p>
              <p className={`mt-2 text-3xl font-black drop-shadow-[0_0_8px_rgba(56,189,248,0.3)] ${isWeightFavorable ? 'text-sky-400' : 'text-rose-400'}`}>
                {weightChange7d !== null ? `${weightChange7d > 0 ? '+' : ''}${weightChange7d} kg` : '—'}
              </p>
            </div>
            <div className={`p-2.5 rounded-xl group-hover:scale-110 transition-transform ${isWeightFavorable ? 'bg-sky-500/10 text-sky-400' : 'bg-rose-500/10 text-rose-400'}`}>
              {weightChange7d !== null && weightChange7d > 0 ? <TrendingUp className="h-5 w-5" /> : <TrendingDown className="h-5 w-5" />}
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-400 font-medium">
            Meta: {settings.weeklyRate > 0 ? '+' : ''}{settings.weeklyRate} kg/sem
          </p>
        </div>

        {/* Card 3: Balanço Energético Real vs TDEE */}
        <div className="glass-card p-5 group hover:border-violet-500/40">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[10px] uppercase text-slate-400 tracking-widest font-semibold">
                {settings.goal === 'gain' ? 'Balanço de Massa' : 'Balanço Energético'}
              </p>
              <p className="mt-2 text-3xl font-black text-violet-400 drop-shadow-[0_0_8px_rgba(167,139,250,0.3)]">
                {estimatedMassDeltaKg > 0 ? `-${estimatedMassDeltaKg}` : `+${Math.abs(estimatedMassDeltaKg)}`} kg
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-violet-500/10 text-violet-400 group-hover:scale-110 transition-transform">
              <Droplets className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-400 font-medium">Est. vs TDEE ({timeWindow}d · 7700 kcal/kg)</p>
        </div>

        {/* Card 4: Recovery */}
        <div className="glass-card p-5 group hover:border-cyan-500/40">
          <div className="flex justify-between items-start">
            <div>
              <p className="text-[10px] uppercase text-slate-400 tracking-widest font-semibold">Recovery Score</p>
              <p className="mt-2 text-3xl font-black text-cyan-400 drop-shadow-[0_0_8px_rgba(34,211,238,0.3)]">
                {recoveryScore}%
              </p>
            </div>
            <div className="p-2.5 rounded-xl bg-cyan-500/10 text-cyan-400 group-hover:scale-110 transition-transform">
              <Heart className="h-5 w-5" />
            </div>
          </div>
          <p className="mt-3 text-xs text-slate-400 font-medium">Sono / Água / Estresse / Dieta</p>
        </div>
      </div>

      {/* ── Toolbar de Gráficos ─────────────────────────────────────────────── */}
      <div className="flex items-center justify-between mt-2 mb-4 px-2">
        <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider flex items-center gap-2">
          <Calendar className="h-4 w-4 text-indigo-400" />
          Análise Visual
        </h3>
        <div className="flex bg-slate-900/80 rounded-lg p-1 border border-slate-700/50">
          {TIME_WINDOWS.map((d) => (
            <button
              key={d}
              onClick={() => setTimeWindow(d)}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-all ${
                timeWindow === d
                  ? 'bg-slate-700 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
              }`}
            >
              {d}D
            </button>
          ))}
        </div>
      </div>

      {/* ── Gráfico 1: Peso EWMA + Projeção ─────────────────────────────────── */}
      <div className="glass-card p-5 pt-6 pb-2">
        <h4 className="text-xs font-bold text-slate-500 mb-6 tracking-widest uppercase ml-2">Tendência Preditiva de Peso (EWMA)</h4>
        <ResponsiveContainer width="100%" height={320}>
          <LineChart data={predictiveData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
            <XAxis dataKey="data" stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dy={10} />
            <YAxis stroke="#64748b" domain={['dataMin - 1.5', 'dataMax + 1.5']} tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dx={-10} />
            <Tooltip content={<CustomTooltip />} />
            <Legend wrapperStyle={{ paddingTop: '20px' }} iconType="circle" />
            <Line type="monotone" dataKey="Peso Real" stroke="#94a3b8" strokeWidth={1.5} dot={{ r: 3, fill: '#0f172a' }} connectNulls opacity={0.6} />
            <Line type="monotone" dataKey="Peso EWMA" stroke="#38bdf8" strokeWidth={3} dot={false} connectNulls />
            <Line type="monotone" dataKey="Projeção de Peso" stroke="#7dd3fc" strokeWidth={2.5} dot={false} strokeDasharray="4 4" />
          </LineChart>
        </ResponsiveContainer>
      </div>

      {/* ── Gráficos 2 e 3: Balanço Energético e Macros ─────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="glass-card p-5 pt-6 pb-2">
          <div className="flex items-center justify-between mb-6 px-2 gap-2 flex-wrap">
            <h4 className="text-xs font-bold text-slate-500 tracking-widest uppercase">Balanço Energético Acumulado</h4>
            <span className="text-[10px] text-amber-300/80 flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-sm bg-amber-500/70 border border-amber-400" />
              Barras âmbar = dia estimado
            </span>
          </div>
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart data={deficitData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
              <defs>
                <linearGradient id="thermoGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#22c55e" stopOpacity={0.5} />
                  <stop offset="95%" stopColor="#22c55e" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="date" stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dy={10} />
              <YAxis stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dx={-10} />
              <Tooltip content={<CustomTooltip />} />
              <Legend wrapperStyle={{ paddingTop: '20px' }} iconType="circle" />
              <Bar dataKey="Déficit Diário" barSize={16} fill="#64748b" radius={[4, 4, 0, 0]} opacity={0.6}>
                {deficitData.map((entry, idx) => (
                  <Cell
                    key={`deficit-${idx}`}
                    fill={entry.isEstimated ? '#f59e0b' : '#64748b'}
                    fillOpacity={entry.isEstimated ? 0.55 : 0.5}
                    stroke={entry.isEstimated ? '#fbbf24' : 'none'}
                    strokeDasharray={entry.isEstimated ? '3 2' : undefined}
                  />
                ))}
              </Bar>
              <Area type="monotone" dataKey="Acúmulo Termodinâmico" fill="url(#thermoGrad)" stroke="#22c55e" strokeWidth={2.5} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>

        <div className="glass-card p-5 pt-6 pb-2">
          <div className="flex items-center justify-between mb-6 px-2 gap-2 flex-wrap">
            <h4 className="text-xs font-bold text-slate-500 tracking-widest uppercase">Macronutrientes Primários (Kcal vs Prot)</h4>
            <span className="text-[10px] text-amber-300/80 flex items-center gap-1">
              <span className="inline-block w-2 h-2 rounded-sm bg-amber-500/70 border border-amber-400" />
              Barras âmbar = dia estimado
            </span>
          </div>
          <ResponsiveContainer width="100%" height={300}>
            <ComposedChart data={macrosData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
              <XAxis dataKey="date" stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dy={10} />
              <YAxis yAxisId="left" stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dx={-10} />
              <YAxis yAxisId="right" orientation="right" stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dx={10} domain={[0, 'dataMax + 50']} />
              <Tooltip content={<CustomTooltip />} />
              <Legend wrapperStyle={{ paddingTop: '20px' }} iconType="circle" />
              <ReferenceLine y={settings.currentCalorieTarget} yAxisId="left" stroke="#22c55e" strokeDasharray="3 3" opacity={0.5} label={{ value: 'Meta Kcal', fill: '#22c55e', fontSize: 10, position: 'insideTopLeft' }} />
              <ReferenceLine y={targetProtein} yAxisId="right" stroke="#60a5fa" strokeDasharray="3 3" opacity={0.5} label={{ value: `Meta Prot (${targetProtein}g)`, fill: '#60a5fa', fontSize: 10, position: 'insideTopRight' }} />
              <Bar yAxisId="left" dataKey="Kcal Consumida" barSize={16} fill="#475569" radius={[4, 4, 0, 0]}>
                {macrosData.map((entry, idx) => (
                  <Cell
                    key={`kcal-${idx}`}
                    fill={entry.isEstimated ? '#f59e0b' : '#475569'}
                    fillOpacity={entry.isEstimated ? 0.55 : 0.9}
                    stroke={entry.isEstimated ? '#fbbf24' : 'none'}
                    strokeDasharray={entry.isEstimated ? '3 2' : undefined}
                  />
                ))}
              </Bar>
              <Line yAxisId="right" type="monotone" dataKey="Proteína (g)" stroke="#60a5fa" strokeWidth={2.5} dot={{ r: 4, fill: '#0f172a' }} connectNulls />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* ── Gráficos 4 e 5: Cintura e Radar ─────────────────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <div className="glass-card p-5 pt-6 pb-2">
          <h4 className="text-xs font-bold text-slate-500 mb-6 tracking-widest uppercase ml-2">Tendência de Cintura (EMA 5d)</h4>
          {hasWaistData ? (
            <ResponsiveContainer width="100%" height={300}>
              <LineChart data={waistData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--border-subtle)" vertical={false} />
                <XAxis dataKey="date" stroke="#64748b" tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dy={10} />
                <YAxis stroke="#64748b" domain={['dataMin - 2', 'dataMax + 2']} tick={{ fontSize: 12 }} axisLine={false} tickLine={false} dx={-10} />
                <Tooltip content={<CustomTooltip />} />
                <Legend wrapperStyle={{ paddingTop: '20px' }} iconType="circle" />
                <Line type="monotone" dataKey="Cintura Real" stroke="#cbd5e1" strokeWidth={1.5} dot={{ r: 3, fill: '#0f172a' }} connectNulls opacity={0.6} />
                <Line type="monotone" dataKey="Cintura Tendência" stroke="#a78bfa" strokeWidth={3} dot={false} connectNulls />
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-[300px] flex items-center justify-center text-slate-500 text-sm">
              Registre a circunferência da cintura em pelo menos 3 dias para visualizar a tendência.
            </div>
          )}
        </div>

        <div className="glass-card p-5 pt-6 pb-2 flex flex-col items-center justify-center">
          <h4 className="text-xs font-bold text-slate-500 mb-2 tracking-widest uppercase self-start ml-2 w-full">Radar de Recuperação (7d)</h4>
          <ResponsiveContainer width="100%" height={300}>
            <RadarChart data={radarData} outerRadius="75%" margin={{ top: 10, right: 10, bottom: 10, left: 10 }}>
              <PolarGrid stroke="var(--border-subtle)" />
              <PolarAngleAxis dataKey="subject" stroke="#94a3b8" tick={{ fontSize: 12 }} />
              <PolarRadiusAxis angle={30} domain={[0, 100]} tick={false} axisLine={false} />
              <Radar dataKey="score" name="Score" stroke="#22d3ee" strokeWidth={2} fill="#22d3ee" fillOpacity={0.25} />
              <Tooltip content={<CustomTooltip />} />
            </RadarChart>
          </ResponsiveContainer>
        </div>
      </div>

    </div>
  );
});

export default MetabolicCharts;
