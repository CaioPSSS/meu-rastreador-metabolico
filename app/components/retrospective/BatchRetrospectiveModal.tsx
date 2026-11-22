'use client';

import { useState } from 'react';
import { X, Check, Sparkles, CalendarRange, ListChecks, Loader2 } from 'lucide-react';
import ModalPortal from '@/app/components/ModalPortal';
import { Log } from '@/app/hooks/useMetabolicData';
import { EXERCISE_EATBACK_FACTOR } from '@/lib/metabolicAlgo';
import { formatDateBR } from '@/lib/chartUtils';
import {
  ADHERENCE_TIERS,
  AdherenceScaleConfig,
  AdherenceTier,
  PROTEIN_TIERS,
  ProteinTier,
  computeScaleEstimate,
  normalizeAdherenceScaleConfig,
} from '@/lib/retrospectiveConfig';

interface BatchRetrospectiveModalProps {
  isOpen: boolean;
  onClose: () => void;
  missingDates: string[];
  logs: Log[];
  calorieTarget: number;
  baselineProteinG?: number | null;
  userWeightKg?: number | null;
  scaleConfig?: AdherenceScaleConfig;
  onSaved: () => Promise<void> | void;
  onOpenDetailedForDate: (date: string) => void;
}

interface DayDraft {
  adherenceTier: AdherenceTier;
  proteinTier: ProteinTier | null;
}

export default function BatchRetrospectiveModal({
  isOpen,
  onClose,
  missingDates,
  logs,
  calorieTarget,
  baselineProteinG,
  userWeightKg,
  scaleConfig,
  onSaved,
  onOpenDetailedForDate,
}: BatchRetrospectiveModalProps) {
  const [tab, setTab] = useState<'daily' | 'period'>('daily');
  const [drafts, setDrafts] = useState<Record<string, DayDraft>>({});

  // Estado do modo período
  const [selectedDates, setSelectedDates] = useState<string[]>(() => missingDates);
  const [periodTier, setPeriodTier] = useState<AdherenceTier>('off_diet');
  const [periodProtein, setPeriodProtein] = useState<ProteinTier | null>(null);

  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const normalizedConfig = normalizeAdherenceScaleConfig(scaleConfig);

  const setDayTier = (date: string, tier: AdherenceTier) => {
    setDrafts((prev) => {
      const current = prev[date];
      if (current?.adherenceTier === tier) {
        const next = { ...prev };
        delete next[date];
        return next;
      }
      return {
        ...prev,
        [date]: {
          adherenceTier: tier,
          proteinTier: current?.proteinTier ?? null,
        },
      };
    });
  };

  const toggleDateSelection = (date: string) => {
    setSelectedDates((prev) =>
      prev.includes(date) ? prev.filter((d) => d !== date) : [...prev, date],
    );
  };

  const applyPeriodToDrafts = () => {
    setDrafts((prev) => {
      const next = { ...prev };
      for (const date of selectedDates) {
        next[date] = {
          adherenceTier: periodTier,
          proteinTier: periodProtein,
        };
      }
      return next;
    });
    setTab('daily');
  };

  const configuredEntries = Object.entries(drafts);

  const handleSaveBatch = async () => {
    if (configuredEntries.length === 0) return;
    setSaving(true);
    setErrorMsg(null);

    try {
      const entries = configuredEntries.map(([date, draft]) => ({
        date,
        adherenceTier: draft.adherenceTier,
        proteinTier: draft.proteinTier,
        mode: 'scale' as const,
      }));

      const res = await fetch('/api/logs/retrospective', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao salvar registros em lote.');
      }

      await onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao salvar lote.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalPortal isOpen={isOpen} onClose={onClose} ariaLabel="Retomada Rápida de Registros">
      <div
        className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center bg-slate-950/85 px-4 py-6 backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-3xl rounded-3xl border border-slate-700/80 bg-slate-900 p-5 sm:p-6 shadow-2xl my-auto space-y-5">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs uppercase tracking-widest font-semibold text-amber-300">
                Retomada Rápida (Catch-up)
              </span>
              <h2 className="mt-1 text-lg font-bold text-slate-100">
                Preencher {missingDates.length} dia(s) recente(s) sem registro
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Marque dia a dia em 1 toque ou aplique a um período inteiro (ex.: viagem). Para detalhar com texto/IA, clique no ícone ✨ do dia.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-400 hover:text-white transition"
              aria-label="Fechar"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Switch de modo */}
          <div className="flex bg-slate-950/80 border border-slate-800 p-1 rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setTab('daily')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                tab === 'daily' ? 'bg-slate-800 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <ListChecks className="h-3.5 w-3.5" /> Dia a dia
            </button>
            <button
              type="button"
              onClick={() => setTab('period')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition ${
                tab === 'period' ? 'bg-slate-800 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <CalendarRange className="h-3.5 w-3.5" /> Aplicar a um período
            </button>
          </div>

          {/* Conteúdo */}
          {tab === 'daily' ? (
            <div className="space-y-2.5 max-h-[52vh] overflow-y-auto pr-1">
              {missingDates.map((date) => {
                const dayLog = logs.find((l) => l.date === date);
                const draft = drafts[date];
                const preview = draft
                  ? computeScaleEstimate({
                      baseCalorieTarget: calorieTarget,
                      caloriesBurned: dayLog?.caloriesBurned ?? null,
                      eatbackFactor: EXERCISE_EATBACK_FACTOR,
                      adherenceTier: draft.adherenceTier,
                      proteinTier: draft.proteinTier,
                      baselineProteinG,
                      userWeightKg: dayLog?.weight ?? userWeightKg ?? null,
                      scaleConfig: normalizedConfig,
                    })
                  : null;

                return (
                  <div
                    key={date}
                    className={`rounded-2xl border p-3 transition ${
                      draft
                        ? 'border-emerald-500/35 bg-emerald-500/5'
                        : 'border-slate-800 bg-slate-950/50'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <div className="flex items-center justify-between sm:justify-start gap-2.5 min-w-[140px]">
                        <div>
                          <span className="text-sm font-bold text-slate-200 block">
                            {formatDateBR(date)}
                          </span>
                          <span className="text-[11px] text-slate-500">
                            {preview
                              ? `~${preview.estimatedCalories.toLocaleString('pt-BR')} kcal`
                              : dayLog?.caloriesBurned
                                ? `Treino: ${dayLog.caloriesBurned} kcal`
                                : 'Sem registro'}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 flex-1">
                        {ADHERENCE_TIERS.map((tier) => {
                          const isSelected = draft?.adherenceTier === tier.value;
                          return (
                            <button
                              key={tier.value}
                              type="button"
                              onClick={() => setDayTier(date, tier.value)}
                              className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold border transition flex items-center gap-1 ${
                                isSelected
                                  ? 'bg-emerald-500/20 border-emerald-400 text-white'
                                  : 'bg-slate-900 border-slate-700/80 text-slate-300 hover:border-slate-500'
                              }`}
                            >
                              <span>{tier.emoji}</span>
                              <span>{tier.shortLabel}</span>
                            </button>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenDetailedForDate(date);
                          }}
                          className="ml-auto px-2.5 py-1.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 text-indigo-300 text-xs font-semibold transition flex items-center gap-1"
                          title="Abrir recordatório detalhado com IA para este dia"
                        >
                          <Sparkles className="h-3.5 w-3.5" /> IA
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-4">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                    1. Selecione os dias do período ({selectedDates.length} selecionados)
                  </span>
                  <div className="flex gap-2 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedDates(missingDates)}
                      className="text-indigo-300 hover:underline"
                    >
                      Todos
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedDates([])}
                      className="text-slate-400 hover:underline"
                    >
                      Limpar
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {missingDates.map((date) => {
                    const checked = selectedDates.includes(date);
                    return (
                      <button
                        key={date}
                        type="button"
                        onClick={() => toggleDateSelection(date)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                          checked
                            ? 'bg-indigo-500/20 border-indigo-400 text-white'
                            : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {formatDateBR(date)}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-xs uppercase tracking-wider font-semibold text-slate-400 block">
                  2. Escala padrão para o período
                </span>
                <div className="flex flex-wrap gap-2">
                  {ADHERENCE_TIERS.map((tier) => (
                    <button
                      key={tier.value}
                      type="button"
                      onClick={() => setPeriodTier(tier.value)}
                      className={`px-3 py-2 rounded-xl text-xs font-semibold border transition flex items-center gap-1.5 ${
                        periodTier === tier.value
                          ? 'bg-emerald-500/20 border-emerald-400 text-white'
                          : 'bg-slate-900 border-slate-700 text-slate-300'
                      }`}
                    >
                      <span>{tier.emoji}</span>
                      <span>{tier.label}</span>
                      <span className="text-[10px] opacity-75">
                        ({normalizedConfig.caloriesPct[tier.value] > 0
                          ? `+${normalizedConfig.caloriesPct[tier.value]}%`
                          : `${normalizedConfig.caloriesPct[tier.value]}%`})
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-xs uppercase tracking-wider font-semibold text-slate-400 block">
                  3. Proteína no período <span className="text-slate-600 normal-case">(opcional)</span>
                </span>
                <div className="flex gap-2">
                  {PROTEIN_TIERS.map((p) => (
                    <button
                      key={p.value}
                      type="button"
                      onClick={() => setPeriodProtein(periodProtein === p.value ? null : p.value)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition ${
                        periodProtein === p.value
                          ? 'bg-blue-500/20 border-blue-400 text-white'
                          : 'bg-slate-900 border-slate-700 text-slate-300'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  onClick={applyPeriodToDrafts}
                  disabled={selectedDates.length === 0}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition disabled:opacity-40"
                >
                  Aplicar aos {selectedDates.length} dia(s) e revisar
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <span className="text-xs text-slate-400">
              {configuredEntries.length > 0
                ? `${configuredEntries.length} dia(s) pronto(s) para salvar`
                : 'Selecione a escala de pelo menos 1 dia'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveBatch}
                disabled={saving || configuredEntries.length === 0}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white text-xs font-bold shadow-lg transition flex items-center gap-1.5 disabled:opacity-40"
              >
                {saving ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Salvando...
                  </>
                ) : (
                  <>
                    <Check className="h-3.5 w-3.5" /> Salvar {configuredEntries.length} dia(s)
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
