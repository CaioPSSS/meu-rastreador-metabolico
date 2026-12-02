'use client';

import { Log } from '@/app/hooks/useMetabolicData';
import { formatDateBR } from '@/lib/chartUtils';
import { getExerciseCalorieSummary } from '@/lib/metabolicAlgo';
import { CheckCircle2, AlertTriangle, Edit2, History } from 'lucide-react';
import {
  LOGGING_MODE_META,
  getAdherenceTierMeta,
  isEstimatedLoggingMode,
  normalizeLoggingMode,
} from '@/lib/retrospectiveConfig';

interface RecentHistoryTableProps {
  logs: Log[];
  goal?: string;
  onEditLog: (log: Log) => void;
  onOpenRetrospective?: (date: string) => void;
}

const PILL_COLORS: Record<string, string> = {
  'Descanso':   'bg-slate-700/60 text-slate-300 border-slate-500/40',
  'Musculação': 'bg-blue-500/15 text-blue-300 border-blue-500/30',
  'Corrida':    'bg-amber-500/15 text-amber-300 border-amber-500/30',
  'Híbrido':    'bg-indigo-500/15 text-indigo-300 border-indigo-500/30',
  'Livre':      'bg-purple-500/15 text-purple-300 border-purple-500/30',
};

function getWeightDeltaColor(delta: number, goal?: string): string {
  if (delta === 0) return 'text-slate-400';
  if (goal === 'gain') {
    return delta > 0 ? 'text-emerald-400' : 'text-amber-400';
  }
  if (goal === 'maintenance') {
    return Math.abs(delta) <= 0.4 ? 'text-emerald-400' : 'text-amber-400';
  }
  return delta < 0 ? 'text-sky-400' : 'text-rose-400';
}

export default function RecentHistoryTable({
  logs,
  goal,
  onEditLog,
  onOpenRetrospective,
}: RecentHistoryTableProps) {
  // Calcula delta contra o registro anterior QUE POSSUI PESO (não apenas logs[index + 1] — AUD-P2-12)
  const enriched = logs.map((log, index) => {
    const mode = normalizeLoggingMode(log.loggingMode);
    const isEstimated = isEstimatedLoggingMode(mode);
    const adherenceMeta = getAdherenceTierMeta(log.adherenceTier);
    const isComplete = log.weight !== null && log.caloriesConsumed !== null;
    const exercise = getExerciseCalorieSummary(log);

    let weightDelta: number | null = null;
    if (log.weight !== null) {
      for (let j = index + 1; j < logs.length; j++) {
        const prevW = logs[j].weight;
        if (prevW !== null && Number.isFinite(prevW)) {
          weightDelta = parseFloat((log.weight - prevW).toFixed(1));
          break;
        }
      }
    }

    return { log, mode, isEstimated, adherenceMeta, isComplete, weightDelta, exercise };
  });

  return (
    <section className="glass-card p-0 overflow-hidden">
      <div className="p-5 border-b border-slate-700/50 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
          Histórico Recente ({logs.length} dias)
        </h3>
        <span className="hidden md:inline text-xs text-slate-400">
          Clique no lápis para editar ou no relógio para estimativa retrospectiva
        </span>
      </div>

      {/* ── Layout em Cards para Mobile (< md — AUD-P2-16) ─────────────────── */}
      <div className="md:hidden divide-y divide-slate-800/70">
        {enriched.map(({ log, mode, isEstimated, adherenceMeta, isComplete, weightDelta }) => (
          <div key={log.date} className="p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {isComplete ? (
                  <CheckCircle2
                    className={`h-4 w-4 ${isEstimated ? 'text-amber-400' : 'text-emerald-400'}`}
                    aria-hidden="true"
                  />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-amber-400" aria-hidden="true" />
                )}
                <span className="font-semibold text-slate-100 text-sm">{formatDateBR(log.date)}</span>
                <span className={`px-2 py-0.5 text-[11px] font-medium rounded-full border ${PILL_COLORS[log.trainingType] || PILL_COLORS['Descanso']}`}>
                  {log.trainingType}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onEditLog(log)}
                  aria-label={`Editar registro de ${formatDateBR(log.date)}`}
                  className="p-1.5 rounded-lg text-slate-300 hover:text-indigo-300 hover:bg-indigo-500/10 transition-colors"
                >
                  <Edit2 className="h-4 w-4" />
                </button>
                {onOpenRetrospective && (
                  <button
                    type="button"
                    onClick={() => onOpenRetrospective(log.date)}
                    aria-label={`Registro retrospectivo de ${formatDateBR(log.date)}`}
                    className={`p-1.5 rounded-lg transition-colors ${
                      isEstimated
                        ? 'text-amber-300 hover:bg-amber-500/15'
                        : 'text-slate-300 hover:text-amber-300 hover:bg-amber-500/10'
                    }`}
                  >
                    <History className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="bg-slate-900/60 rounded-xl p-2 border border-slate-800/80">
                <span className="text-slate-400 block text-[10px] uppercase">Peso</span>
                {log.weight !== null ? (
                  <div className="flex items-baseline gap-1 mt-0.5">
                    <span className="font-semibold text-white">{log.weight} kg</span>
                    {weightDelta !== null && (
                      <span className={`text-[11px] font-semibold ${getWeightDeltaColor(weightDelta, goal)}`}>
                        {weightDelta > 0 ? '+' : ''}{weightDelta}
                      </span>
                    )}
                  </div>
                ) : (
                  <span className="text-slate-400">—</span>
                )}
              </div>

              <div className="bg-slate-900/60 rounded-xl p-2 border border-slate-800/80">
                <span className="text-slate-400 block text-[10px] uppercase">Nutrição</span>
                <span className={`font-semibold block mt-0.5 ${isEstimated ? 'text-amber-200' : 'text-emerald-200'}`}>
                  {log.caloriesConsumed !== null ? `${isEstimated ? '~' : ''}${log.caloriesConsumed} kcal` : '—'}
                </span>
                <span className="text-blue-200 text-[11px]">
                  {log.proteinConsumed !== null ? `${isEstimated ? '~' : ''}${log.proteinConsumed}g P` : '— P'}
                </span>
              </div>

              <div className="bg-slate-900/60 rounded-xl p-2 border border-slate-800/80">
                <span className="text-slate-400 block text-[10px] uppercase">Recuperação</span>
                <span className="text-violet-200 block mt-0.5">
                  {log.sleepHours !== null ? `${log.sleepHours}h sono` : '— sono'}
                </span>
                <span className="text-cyan-200 text-[11px]">
                  {log.waterIntake !== null ? `${log.waterIntake}ml` : '— água'}
                </span>
              </div>
            </div>

            {(isEstimated || adherenceMeta) && (
              <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
                {isEstimated && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200 font-semibold">
                    {LOGGING_MODE_META[mode].label}
                  </span>
                )}
                {adherenceMeta && (
                  <span className="text-slate-300">
                    {adherenceMeta.emoji} {adherenceMeta.shortLabel}
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* ── Tabela para Desktop (>= md) ────────────────────────────────────── */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left text-sm text-slate-300 min-w-[780px]">
          <thead className="text-xs uppercase bg-slate-900/40 text-slate-400 border-b border-slate-700/50">
            <tr>
              <th className="p-4 font-semibold tracking-wider sticky left-0 bg-[#0c1322] z-10 w-[140px] shadow-[4px_0_10px_rgba(0,0,0,0.2)]">Data</th>
              <th className="p-4 font-semibold tracking-wider">Peso & Delta</th>
              <th className="p-4 font-semibold tracking-wider">Kcal / Prot</th>
              <th className="p-4 font-semibold tracking-wider">Sono / Água</th>
              <th className="p-4 font-semibold tracking-wider">Treino</th>
              <th className="p-4 font-semibold tracking-wider w-[110px]">Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700/40">
            {enriched.map(({ log, mode, isEstimated, adherenceMeta, isComplete, weightDelta, exercise }) => (
              <tr key={log.date} className="hover:bg-slate-700/20 transition-colors group">
                <td className="p-4 font-medium text-slate-200 sticky left-0 bg-[#0d1527] group-hover:bg-[#121c32] z-10 transition-colors shadow-[4px_0_10px_rgba(0,0,0,0.1)]">
                  <div className="flex items-center gap-2.5">
                    {isComplete ? (
                      <span title={isEstimated ? `Registro completo (${LOGGING_MODE_META[mode].label})` : 'Registro completo'}>
                        <CheckCircle2 className={`h-4 w-4 ${isEstimated ? 'text-amber-400/90' : 'text-emerald-500/80'}`} />
                      </span>
                    ) : (
                      <span title="Registro parcial"><AlertTriangle className="h-4 w-4 text-amber-500/80" /></span>
                    )}
                    <span>{formatDateBR(log.date)}</span>
                  </div>
                </td>

                <td className="p-4">
                  {log.weight !== null ? (
                    <div className="flex items-baseline gap-2">
                      <span className="text-white font-medium">{log.weight} kg</span>
                      {weightDelta !== null && (
                        <span className={`text-xs font-semibold ${getWeightDeltaColor(weightDelta, goal)}`}>
                          {weightDelta > 0 ? '+' : ''}{weightDelta}
                        </span>
                      )}
                    </div>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>

                <td className="p-4">
                  <div className="flex flex-col gap-1 text-xs">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={isEstimated ? 'text-amber-200 font-semibold' : 'text-emerald-200'}>
                        {log.caloriesConsumed !== null
                          ? `${isEstimated ? '~' : ''}${log.caloriesConsumed} kcal`
                          : <span className="text-slate-400">— kcal</span>}
                      </span>
                      {isEstimated && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-200 font-semibold"
                          title={
                            log.retrospectiveCaloriesMin != null && log.retrospectiveCaloriesMax != null
                              ? `Faixa estimada: ${log.retrospectiveCaloriesMin}–${log.retrospectiveCaloriesMax} kcal`
                              : LOGGING_MODE_META[mode].label
                          }
                        >
                          {LOGGING_MODE_META[mode].shortLabel}
                        </span>
                      )}
                      {adherenceMeta && (
                        <span className="text-[10px] text-slate-300">
                          {adherenceMeta.emoji} {adherenceMeta.shortLabel}
                        </span>
                      )}
                    </div>
                    <span className="text-blue-200">
                      {log.proteinConsumed !== null
                        ? `${isEstimated ? '~' : ''}${log.proteinConsumed}g prot`
                        : <span className="text-slate-400">— prot</span>}
                    </span>
                  </div>
                </td>

                <td className="p-4">
                  <div className="flex flex-col gap-1 text-xs">
                    <span className="text-violet-200">
                      {log.sleepHours !== null ? `${log.sleepHours}h sono` : <span className="text-slate-400">— sono</span>}
                    </span>
                    <span className="text-cyan-200">
                      {log.waterIntake !== null ? `${log.waterIntake}ml água` : <span className="text-slate-400">— água</span>}
                    </span>
                  </div>
                </td>

                <td className="p-4">
                  <div className="flex flex-col gap-1">
                    <span className={`px-3 py-1 text-xs font-medium rounded-full border w-fit ${PILL_COLORS[log.trainingType] || PILL_COLORS['Descanso']}`}>
                      {log.trainingType}
                    </span>
                    {exercise.grossCalories > 0 && (
                      <span className="text-[11px] text-orange-300">
                        {exercise.grossCalories} bruto · +{exercise.dietCredit} liq.
                      </span>
                    )}
                  </div>
                </td>

                <td className="p-4">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onEditLog(log)}
                      aria-label={`Editar registro de ${formatDateBR(log.date)}`}
                      className="p-1.5 rounded-lg text-slate-300 hover:text-indigo-300 hover:bg-indigo-500/10 transition-colors"
                      title="Editar registro diário"
                    >
                      <Edit2 className="h-4 w-4" />
                    </button>
                    {onOpenRetrospective && (
                      <button
                        type="button"
                        onClick={() => onOpenRetrospective(log.date)}
                        aria-label={`Registro retrospectivo de ${formatDateBR(log.date)}`}
                        className={`p-1.5 rounded-lg transition-colors ${
                          isEstimated
                            ? 'text-amber-300 hover:bg-amber-500/15'
                            : 'text-slate-300 hover:text-amber-300 hover:bg-amber-500/10'
                        }`}
                        title={isEstimated ? 'Editar estimativa retrospectiva' : 'Registro retrospectivo / completar dia'}
                      >
                        <History className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
