'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  X,
  Sparkles,
  Settings2,
  Check,
  AlertTriangle,
  Trash2,
  Loader2,
  RotateCcw,
  Layers,
} from 'lucide-react';
import ModalPortal from '@/app/components/ModalPortal';
import { Log } from '@/app/hooks/useMetabolicData';
import { getExerciseCalorieSummary } from '@/lib/metabolicAlgo';
import { formatDateBR } from '@/lib/chartUtils';
import {
  ADHERENCE_TIERS,
  AdherenceScaleConfig,
  AdherenceTier,
  DEFAULT_ADHERENCE_SCALE_CONFIG,
  DietaryRecallEstimate,
  PROTEIN_TIERS,
  ProteinTier,
  RecallBreakdownItem,
  computeScaleEstimate,
  isEstimatedLoggingMode,
  normalizeAdherenceScaleConfig,
} from '@/lib/retrospectiveConfig';

interface RetrospectiveLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  date: string;
  existingLog?: Log | null;
  trackedTotals?: { calories: number; protein: number } | null;
  calorieTarget: number;
  baselineProteinG?: number | null;
  userWeightKg?: number | null;
  scaleConfig?: AdherenceScaleConfig;
  onSaved: () => Promise<void> | void;
}

const TIER_STYLES: Record<string, { idle: string; active: string }> = {
  sky: {
    idle: 'border-sky-500/25 bg-sky-500/5 hover:border-sky-400/50 text-sky-200',
    active: 'border-sky-400 bg-sky-500/20 text-white ring-1 ring-sky-400/50',
  },
  emerald: {
    idle: 'border-emerald-500/25 bg-emerald-500/5 hover:border-emerald-400/50 text-emerald-200',
    active: 'border-emerald-400 bg-emerald-500/20 text-white ring-1 ring-emerald-400/50',
  },
  amber: {
    idle: 'border-amber-500/25 bg-amber-500/5 hover:border-amber-400/50 text-amber-200',
    active: 'border-amber-400 bg-amber-500/20 text-white ring-1 ring-amber-400/50',
  },
  orange: {
    idle: 'border-orange-500/25 bg-orange-500/5 hover:border-orange-400/50 text-orange-200',
    active: 'border-orange-400 bg-orange-500/20 text-white ring-1 ring-orange-400/50',
  },
  rose: {
    idle: 'border-rose-500/25 bg-rose-500/5 hover:border-rose-400/50 text-rose-200',
    active: 'border-rose-400 bg-rose-500/20 text-white ring-1 ring-rose-400/50',
  },
};

export default function RetrospectiveLogModal({
  isOpen,
  onClose,
  date,
  existingLog,
  trackedTotals,
  calorieTarget,
  baselineProteinG,
  userWeightKg,
  scaleConfig,
  onSaved,
}: RetrospectiveLogModalProps) {
  const normalizedInitialConfig = useMemo(
    () => normalizeAdherenceScaleConfig(scaleConfig),
    [scaleConfig],
  );

  const [liveTrackedTotals, setLiveTrackedTotals] = useState<{ calories: number; protein: number } | null>(
    trackedTotals ?? null,
  );

  const hasTrackedItems = Boolean(liveTrackedTotals && liveTrackedTotals.calories > 0);
  const trackedCalories = liveTrackedTotals?.calories ?? 0;
  const trackedProtein = liveTrackedTotals?.protein ?? 0;

  const [localScaleConfig, setLocalScaleConfig] = useState<AdherenceScaleConfig>(normalizedInitialConfig);
  const [showCalibration, setShowCalibration] = useState(false);
  const [savingCalibration, setSavingCalibration] = useState(false);

  const [adherenceTier, setAdherenceTier] = useState<AdherenceTier>(
    existingLog?.adherenceTier ?? 'on_target',
  );
  const [proteinTier, setProteinTier] = useState<ProteinTier | null>(
    existingLog?.proteinTier ?? null,
  );
  const [isPartialMode, setIsPartialMode] = useState<boolean>(
    hasTrackedItems || existingLog?.loggingMode === 'partial_completed',
  );

  // Camada 2: Recordatório por texto via IA
  const [recallText, setRecallText] = useState<string>(existingLog?.recallText ?? '');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<DietaryRecallEstimate | null>(null);

  // Valores editáveis após revisão da IA (ou ajuste manual)
  const existingHasBreakdown = Boolean(
    existingLog?.recallBreakdown &&
      Array.isArray(existingLog.recallBreakdown) &&
      existingLog.recallBreakdown.length > 0,
  );
  const [editedCalories, setEditedCalories] = useState<string>(
    existingHasBreakdown
      ? String(existingLog?.retrospectiveCalories ?? existingLog?.caloriesConsumed ?? '')
      : '',
  );
  const [editedProtein, setEditedProtein] = useState<string>(
    existingHasBreakdown
      ? String(existingLog?.retrospectiveProtein ?? existingLog?.proteinConsumed ?? '')
      : '',
  );
  const [editedItems, setEditedItems] = useState<RecallBreakdownItem[]>(
    existingHasBreakdown && existingLog?.recallBreakdown ? existingLog.recallBreakdown : [],
  );

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Busca autoritativa dos itens já pesados na data alvo para detecção precisa de Dia Parcial
  useEffect(() => {
    if (!isOpen) return;
    let ignore = false;

    const fetchDayMeals = async () => {
      try {
        const res = await fetch(`/api/meals?date=${encodeURIComponent(date)}`);
        if (!ignore && res.ok) {
          const data = await res.json();
          const t = data.totals;
          if (t && typeof t.calories === 'number' && t.calories > 0) {
            setLiveTrackedTotals({ calories: Math.round(t.calories), protein: Math.round(t.protein || 0) });
            if (existingLog?.loggingMode !== 'retrospective_scale' && existingLog?.loggingMode !== 'retrospective_recall') {
              setIsPartialMode(true);
            }
          } else {
            setLiveTrackedTotals(null);
            setIsPartialMode(false);
          }
        }
      } catch {
        // Mantém fallback silenciosamente
      }
    };
    void fetchDayMeals();

    return () => {
      ignore = true;
    };
  }, [isOpen, date, existingLog?.loggingMode]);

  const dayExerciseSummary = useMemo(
    () => getExerciseCalorieSummary(existingLog),
    [existingLog],
  );

  const activeScaleEstimate = useMemo(
    () =>
      computeScaleEstimate({
        baseCalorieTarget: calorieTarget,
        caloriesBurned: dayExerciseSummary.dietCredit,
        eatbackFactor: 1,
        adherenceTier,
        proteinTier,
        baselineProteinG,
        userWeightKg: existingLog?.weight ?? userWeightKg ?? null,
        scaleConfig: localScaleConfig,
      }),
    [calorieTarget, dayExerciseSummary, existingLog, adherenceTier, proteinTier, baselineProteinG, userWeightKg, localScaleConfig],
  );

  // Estimativa efetiva que será salva (considerando se houve revisão IA ou se é escala pura)
  const usingAiReview = aiResult !== null || (editedCalories !== '' && editedItems.length > 0);
  const effectiveRetroCalories = usingAiReview
    ? Math.max(0, Math.round(Number(editedCalories) || 0))
    : isPartialMode && hasTrackedItems
      ? Math.max(0, activeScaleEstimate.estimatedCalories - trackedCalories)
      : activeScaleEstimate.estimatedCalories;

  const effectiveRetroProtein = usingAiReview
    ? Math.max(0, Math.round(Number(editedProtein) || 0))
    : isPartialMode && hasTrackedItems
      ? Math.max(0, activeScaleEstimate.estimatedProtein - trackedProtein)
      : activeScaleEstimate.estimatedProtein;

  const finalDisplayCalories =
    isPartialMode && hasTrackedItems ? trackedCalories + effectiveRetroCalories : effectiveRetroCalories;
  const finalDisplayProtein =
    isPartialMode && hasTrackedItems ? trackedProtein + effectiveRetroProtein : effectiveRetroProtein;

  const handleEstimateWithAi = async () => {
    if (recallText.trim().length < 5) {
      setAiError('Escreva pelo menos uma frase curta sobre o que comeu.');
      return;
    }

    setAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch('/api/ai/dietary-recall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          date,
          recallText: recallText.trim(),
          adherenceTier,
          proteinTier,
          isPartial: isPartialMode && hasTrackedItems,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao gerar estimativa.');
      }

      const estimate: DietaryRecallEstimate = data.estimate;
      setAiResult(estimate);
      setEditedItems(estimate.items || []);
      setEditedCalories(String(estimate.totals.calories));
      setEditedProtein(String(Math.round(estimate.totals.protein)));
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro ao consultar IA.');
    } finally {
      setAiLoading(false);
    }
  };

  const handleRemoveItem = (idx: number) => {
    const next = editedItems.filter((_, i) => i !== idx);
    setEditedItems(next);
    const sumCal = next.reduce((s, it) => s + it.calories, 0);
    const sumProt = next.reduce((s, it) => s + it.protein, 0);
    setEditedCalories(String(Math.round(sumCal)));
    setEditedProtein(String(Math.round(sumProt)));
  };

  const handleSaveCalibration = async () => {
    setSavingCalibration(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/setup', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adherenceScaleConfig: localScaleConfig }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Erro ao salvar calibração.');
      }
      setShowCalibration(false);
      await onSaved();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Falha ao salvar calibração.');
    } finally {
      setSavingCalibration(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setErrorMsg(null);
    try {
      const isPartial = isPartialMode && hasTrackedItems;
      const mode: 'partial' | 'recall' | 'scale' = isPartial
        ? 'partial'
        : usingAiReview
          ? 'recall'
          : 'scale';

      const clampedMin = aiResult
        ? Math.min(effectiveRetroCalories, Math.max(0, aiResult.totals.minCalories))
        : undefined;
      const clampedMax = aiResult
        ? Math.max(effectiveRetroCalories, aiResult.totals.maxCalories)
        : undefined;

      const payload = {
        date,
        adherenceTier,
        proteinTier,
        mode,
        estimatedCalories: effectiveRetroCalories,
        estimatedProtein: effectiveRetroProtein,
        minCalories: clampedMin,
        maxCalories: clampedMax,
        recallText: recallText.trim() || null,
        recallBreakdown: editedItems.length > 0 ? editedItems : null,
      };

      const res = await fetch('/api/logs/retrospective', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao salvar registro retrospectivo.');
      }

      await onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao salvar registro.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearRetrospective = async () => {
    setDeleting(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/logs/retrospective?date=${encodeURIComponent(date)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        throw new Error('Não foi possível remover a estimativa.');
      }
      await onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Erro ao limpar estimativa.');
    } finally {
      setDeleting(false);
    }
  };

  const isExistingRetrospective = isEstimatedLoggingMode(existingLog?.loggingMode);

  return (
    <ModalPortal isOpen={isOpen} onClose={onClose} ariaLabel={`Registro Retrospectivo ${formatDateBR(date)}`}>
      <div
        className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center bg-slate-950/85 px-4 py-6 backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-2xl rounded-3xl border border-slate-700/80 bg-slate-900 p-5 sm:p-6 shadow-2xl my-auto space-y-5">
          {/* Cabeçalho */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-xs uppercase tracking-widest font-semibold text-amber-300">
                  Registro Retrospectivo
                </span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-slate-300 font-medium">
                  {formatDateBR(date)}
                </span>
              </div>
              <h2 className="mt-1 text-lg font-bold text-slate-100">
                {hasTrackedItems ? 'Completar dia parcial ou estimar dia' : 'Como foi a alimentação nesse dia?'}
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                Meta efetiva do dia: <strong className="text-emerald-400">{activeScaleEstimate.effectiveTarget} kcal</strong>
                {dayExerciseSummary.dietCredit > 0 ? ` (inclui +${dayExerciseSummary.dietCredit} kcal líquidos de treino)` : ''}
              </p>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShowCalibration((v) => !v)}
                className={`p-2 rounded-xl border transition ${
                  showCalibration
                    ? 'bg-indigo-500/20 border-indigo-400/50 text-indigo-200'
                    : 'bg-slate-800/70 border-slate-700 text-slate-400 hover:text-white'
                }`}
                title="Calibrar percentuais da escala"
              >
                <Settings2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-400 hover:text-white transition"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Painel opcional de calibração dos percentuais da escala */}
          {showCalibration && (
            <div className="rounded-2xl border border-indigo-500/30 bg-indigo-950/30 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wider text-indigo-300">
                  Calibração dos % da Escala
                </p>
                <button
                  type="button"
                  onClick={() =>
                    setLocalScaleConfig({
                      caloriesPct: { ...DEFAULT_ADHERENCE_SCALE_CONFIG.caloriesPct },
                      proteinFactor: { ...DEFAULT_ADHERENCE_SCALE_CONFIG.proteinFactor },
                    })
                  }
                  className="text-[11px] text-slate-400 hover:text-indigo-300 flex items-center gap-1"
                >
                  <RotateCcw className="h-3 w-3" /> Restaurar padrão
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {ADHERENCE_TIERS.map((tier) => (
                  <div key={tier.value} className="space-y-1">
                    <label className="block text-[10px] text-slate-400 truncate">
                      {tier.emoji} {tier.shortLabel}
                    </label>
                    <div className="flex items-center bg-[#080d1a] border border-slate-700 rounded-lg px-2 py-1">
                      <input
                        type="number"
                        className="w-full bg-transparent text-xs text-white focus:outline-none"
                        value={localScaleConfig.caloriesPct[tier.value]}
                        onChange={(e) =>
                          setLocalScaleConfig((prev) => ({
                            ...prev,
                            caloriesPct: {
                              ...prev.caloriesPct,
                              [tier.value]: Number(e.target.value),
                            },
                          }))
                        }
                      />
                      <span className="text-[10px] text-slate-500">%</span>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleSaveCalibration}
                  disabled={savingCalibration}
                  className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition disabled:opacity-50"
                >
                  {savingCalibration ? 'Salvando...' : 'Salvar calibração'}
                </button>
              </div>
            </div>
          )}

          {/* Banner de detecção de Dia Parcial */}
          {hasTrackedItems && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/8 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 text-xs text-emerald-200">
                  <Layers className="h-4 w-4 text-emerald-400 shrink-0" />
                  <span>
                    Já registrados neste dia: <strong>{trackedCalories} kcal</strong> e <strong>{trackedProtein}g prot</strong>
                  </span>
                </div>
                <div className="flex bg-slate-900/90 rounded-lg p-0.5 border border-slate-700/80 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      setIsPartialMode(true);
                      setAiResult(null);
                      setEditedItems([]);
                      setEditedCalories('');
                      setEditedProtein('');
                    }}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      isPartialMode ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Completar restante
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsPartialMode(false);
                      setAiResult(null);
                      setEditedItems([]);
                      setEditedCalories('');
                      setEditedProtein('');
                    }}
                    className={`px-2.5 py-1 rounded-md font-semibold transition ${
                      !isPartialMode ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Estimar dia inteiro
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-400">
                {isPartialMode
                  ? 'No modo parcial, preservamos o que você já pesou e somamos apenas a parcela estimada do que faltou (peso dinâmico proporcional no motor).'
                  : 'Substitui a estimativa considerando o dia inteiro.'}
              </p>
            </div>
          )}

          {/* Camada 1: Escala Qualitativa (5 níveis) */}
          <div className="space-y-2.5">
            <label className="block text-xs uppercase tracking-wider font-semibold text-slate-400">
              1. Escala de aderência do dia
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
              {ADHERENCE_TIERS.map((tier) => {
                const preview = computeScaleEstimate({
                  baseCalorieTarget: calorieTarget,
                  caloriesBurned: dayExerciseSummary.dietCredit,
                  eatbackFactor: 1,
                  adherenceTier: tier.value,
                  proteinTier,
                  baselineProteinG,
                  userWeightKg: existingLog?.weight ?? userWeightKg ?? null,
                  scaleConfig: localScaleConfig,
                });
                const isSelected = adherenceTier === tier.value;
                const style = TIER_STYLES[tier.accent];

                return (
                  <button
                    key={tier.value}
                    type="button"
                    onClick={() => {
                      setAdherenceTier(tier.value);
                      setAiResult(null);
                      setEditedItems([]);
                      setEditedCalories('');
                      setEditedProtein('');
                    }}
                    className={`flex sm:flex-col items-center sm:items-start justify-between gap-1 rounded-2xl border p-3 text-left transition-all ${
                      isSelected ? style.active : style.idle
                    }`}
                  >
                    <div className="flex sm:flex-col items-center sm:items-start gap-2 sm:gap-1">
                      <span className="text-lg leading-none">{tier.emoji}</span>
                      <div>
                        <span className="block text-xs font-bold leading-tight">{tier.shortLabel}</span>
                        <span className="block text-[10px] opacity-75">
                          {preview.pctOffset > 0 ? `+${preview.pctOffset}%` : `${preview.pctOffset}%`}
                        </span>
                      </div>
                    </div>
                    <span className="text-xs font-extrabold tabular-nums sm:mt-1.5">
                      ~{preview.estimatedCalories.toLocaleString('pt-BR')} kcal
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-slate-500">
              {ADHERENCE_TIERS.find((t) => t.value === adherenceTier)?.description}
            </p>
          </div>

          {/* Seletor opcional de Proteína */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                Proteína aproximada <span className="text-slate-600 normal-case">(opcional — 1 toque)</span>
              </label>
              <span className="text-xs text-blue-300 font-semibold">
                ~{activeScaleEstimate.estimatedProtein}g/dia
              </span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {PROTEIN_TIERS.map((p) => {
                const isSelected = proteinTier === p.value;
                return (
                  <button
                    key={p.value}
                    type="button"
                    onClick={() => setProteinTier(isSelected ? null : p.value)}
                    className={`rounded-xl border px-3 py-2 text-left transition ${
                      isSelected
                        ? 'border-blue-400 bg-blue-500/20 text-white'
                        : 'border-slate-700/70 bg-slate-950/60 text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <span className="block text-xs font-semibold">{p.label}</span>
                    <span className="block text-[10px] text-slate-400 leading-tight mt-0.5">{p.hint}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Camada 2: Recordatório Alimentar por Texto via IA (Opcional) */}
          <div className="rounded-2xl border border-slate-700/70 bg-slate-950/60 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs uppercase tracking-wider font-semibold text-indigo-300 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5" />
                2. Recordatório Alimentar via IA <span className="text-slate-500 normal-case font-normal">(opcional)</span>
              </label>
              <span className="text-[10px] text-slate-500">Melhora precisão de proteína e calorias</span>
            </div>

            <textarea
              rows={3}
              placeholder={
                isPartialMode && hasTrackedItems
                  ? 'Descreva APENAS o que faltou pesar (ex.: jantar fora com 1 x-burguer artesanal, batata frita e 1 lata de refri)...'
                  : 'Descreva o que lembra do dia (ex.: café e almoço normais da dieta, à tarde um pão de queijo, à noite 3 fatias de pizza calabresa e 2 cervejas)...'
              }
              className="w-full rounded-xl bg-[#080d1a] border border-slate-700/80 px-3 py-2.5 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              value={recallText}
              onChange={(e) => setRecallText(e.target.value)}
            />

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-[11px] text-slate-500">
                A IA usa seu histórico típico de refeições + a escala acima como âncora.
              </p>
              <button
                type="button"
                onClick={handleEstimateWithAi}
                disabled={aiLoading || recallText.trim().length < 5}
                className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-40"
              >
                {aiLoading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Estimando...
                  </>
                ) : (
                  <>
                    <Sparkles className="h-3.5 w-3.5" /> Estimar com IA
                  </>
                )}
              </button>
            </div>

            {aiError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {aiError}
              </div>
            )}

            {/* Revisão rápida em 1 clique após estimativa da IA */}
            {usingAiReview && (
              <div className="rounded-xl border border-indigo-500/30 bg-indigo-950/25 p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-indigo-200">
                    Revisão da Estimativa {isPartialMode && hasTrackedItems ? '(Parcela Restante)' : '(Dia Inteiro)'}
                  </span>
                  {aiResult && (
                    <span className="text-[11px] text-slate-400">
                      Faixa: {aiResult.totals.minCalories}–{aiResult.totals.maxCalories} kcal
                    </span>
                  )}
                </div>

                {aiResult?.alignmentNote && (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                    <span>{aiResult.alignmentNote}</span>
                  </div>
                )}

                {editedItems.length > 0 && (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {editedItems.map((item, idx) => (
                      <div
                        key={`${item.name}-${idx}`}
                        className="flex items-center justify-between gap-2 text-xs bg-slate-900/80 border border-slate-800 rounded-lg px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <span className="text-slate-200 font-medium block truncate">{item.name}</span>
                          {item.estimatedPortion && (
                            <span className="text-[10px] text-slate-500">{item.estimatedPortion}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-emerald-300 font-semibold">{item.calories} kcal</span>
                          <span className="text-blue-300">{Math.round(item.protein)}g P</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveItem(idx)}
                            className="text-slate-500 hover:text-rose-400 transition"
                            title="Remover item"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[10px] uppercase text-slate-400 mb-1">
                      {isPartialMode && hasTrackedItems ? 'Kcal restante (editável)' : 'Kcal estimada (editável)'}
                    </label>
                    <input
                      type="number"
                      className="w-full rounded-lg bg-[#080d1a] border border-slate-700 px-2.5 py-1.5 text-sm font-bold text-emerald-300 focus:outline-none focus:border-emerald-500"
                      value={editedCalories}
                      onChange={(e) => setEditedCalories(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase text-slate-400 mb-1">
                      {isPartialMode && hasTrackedItems ? 'Proteína restante (g)' : 'Proteína estimada (g)'}
                    </label>
                    <input
                      type="number"
                      className="w-full rounded-lg bg-[#080d1a] border border-slate-700 px-2.5 py-1.5 text-sm font-bold text-blue-300 focus:outline-none focus:border-blue-500"
                      value={editedProtein}
                      onChange={(e) => setEditedProtein(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Resumo Final & Ações */}
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-800">
            <div className="text-xs">
              <span className="text-slate-400 block">Total estimado que será salvo no dia:</span>
              <span className="text-base font-black text-emerald-400">
                ~{finalDisplayCalories.toLocaleString('pt-BR')} kcal
              </span>
              <span className="mx-2 text-slate-600">•</span>
              <span className="text-sm font-bold text-blue-400">~{finalDisplayProtein}g prot</span>
              <span className="ml-2 text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300">
                {isPartialMode && hasTrackedItems
                  ? 'Peso 0.75 (Parcial)'
                  : usingAiReview || recallText.trim().length > 0
                    ? 'Peso 0.65 (IA)'
                    : 'Peso 0.40 (Escala)'}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {isExistingRetrospective && (
                <button
                  type="button"
                  onClick={handleClearRetrospective}
                  disabled={deleting || saving}
                  className="px-3 py-2.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 text-xs font-semibold transition flex items-center gap-1.5 disabled:opacity-50"
                  title="Remover estimativa retrospectiva deste dia"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deleting ? 'Removendo...' : 'Limpar'}
                </button>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || deleting}
                className="flex-1 sm:flex-none px-5 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white text-sm font-bold shadow-lg transition flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Salvando...
                  </>
                ) : (
                  <>
                    <Check className="h-4 w-4" /> Confirmar e Salvar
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
