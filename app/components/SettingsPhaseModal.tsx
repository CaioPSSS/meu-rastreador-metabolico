'use client';

import { useEffect, useState } from 'react';
import {
  X,
  Sliders,
  RefreshCw,
  Download,
  History,
  Check,
  Loader2,
  Sparkles,
  AlertCircle,
} from 'lucide-react';
import ModalPortal from './ModalPortal';
import { Settings } from '@/app/hooks/useMetabolicData';

interface TargetHistoryEntry {
  id: string;
  previousTarget: number | null;
  newTarget: number;
  delta: number;
  reason: string;
  goal: string;
  weeklyRate: number;
  reasoning: string | null;
  createdAt: string;
}

interface SettingsPhaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: Settings;
  onUpdated: () => Promise<void> | void;
}

const GOAL_LABELS: Record<string, string> = {
  loss: 'Déficit / Definição',
  maintenance: 'Manutenção',
  gain: 'Superávit / Hipertrofia',
};

const REASON_LABELS: Record<string, string> = {
  initial: 'Inicial',
  ai_decision: 'IA Árbitro',
  manual_override: 'Ajuste Manual',
  phase_change: 'Troca de Fase',
  weekly_cycle: 'Ciclo Semanal',
};

const INPUT_CLASS =
  'w-full bg-[#080d1a] border border-slate-700/80 rounded-xl px-3 py-2 text-white text-sm focus:outline-none focus:border-indigo-500/70';

export default function SettingsPhaseModal({
  isOpen,
  onClose,
  settings,
  onUpdated,
}: SettingsPhaseModalProps) {
  const [tab, setTab] = useState<'phase' | 'recalc' | 'history'>('phase');

  const [age, setAge] = useState(String(settings.age));
  const [height, setHeight] = useState(String(settings.height));
  const [gender, setGender] = useState(settings.gender || 'M');
  const [activityLevel, setActivityLevel] = useState(String(settings.activityLevel || 1.55));
  const [goal, setGoal] = useState(settings.goal);
  const [weeklyRate, setWeeklyRate] = useState(String(settings.weeklyRate));
  const [manualTarget, setManualTarget] = useState(String(settings.currentCalorieTarget));
  const [targetMode, setTargetMode] = useState<'keep' | 'recalculate' | 'manual'>('keep');

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [recalibrating, setRecalibrating] = useState(false);
  const [recalibOutput, setRecalibOutput] = useState<{
    applied: boolean;
    previousTarget: number;
    newTarget: number;
    delta: number;
    confidence: string;
    reasoning: string;
  } | null>(null);

  const [history, setHistory] = useState<TargetHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const fetchHistory = async () => {
      setLoadingHistory(true);
      try {
        const res = await fetch('/api/setup?includeHistory=1');
        if (res.ok && active) {
          const data = await res.json();
          if (Array.isArray(data?.targetHistory)) {
            setHistory(data.targetHistory);
          }
        }
      } catch (err) {
        console.error('Erro ao carregar histórico de metas:', err);
      } finally {
        if (active) setLoadingHistory(false);
      }
    };
    void fetchHistory();
    return () => {
      active = false;
    };
  }, [isOpen]);

  const handleGoalChange = (nextGoal: string) => {
    setGoal(nextGoal);
    const absRate = Math.abs(Number(weeklyRate) || 0.5);
    if (nextGoal === 'maintenance') {
      setWeeklyRate('0');
    } else if (nextGoal === 'gain') {
      setWeeklyRate(String(absRate || 0.25));
    } else {
      setWeeklyRate(String(-(absRate || 0.5)));
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    try {
      const payload: Record<string, unknown> = {
        age: Number(age),
        height: Number(height),
        gender,
        activityLevel: Number(activityLevel),
        goal,
        weeklyRate: Number(weeklyRate),
      };

      if (targetMode === 'recalculate') {
        payload.recalculateTarget = true;
        payload.recalcReason = 'phase_change';
      } else if (targetMode === 'manual') {
        payload.currentCalorieTarget = Number(manualTarget);
        payload.recalcReason = 'manual_override';
      }

      const res = await fetch('/api/setup', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao salvar configurações.');
      }

      setManualTarget(String(data.currentCalorieTarget));
      setFeedback({ type: 'ok', text: `Configurações atualizadas! Meta atual: ${data.currentCalorieTarget} kcal.` });
      await onUpdated();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao atualizar configurações.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRunManualRecalibration = async () => {
    setRecalibrating(true);
    setFeedback(null);
    setRecalibOutput(null);

    try {
      const res = await fetch('/api/ai/recalibrate', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Falha ao executar check-in semanal.');
      }

      if (data.recalibration) {
        setRecalibOutput(data.recalibration);
        if (data.recalibration.applied) {
          setManualTarget(String(data.recalibration.newTarget));
          await onUpdated();
        }
      }
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao consultar o Árbitro de Recalibração.',
      });
    } finally {
      setRecalibrating(false);
    }
  };

  if (!isOpen) return null;

  return (
    <ModalPortal isOpen={isOpen} onClose={onClose} ariaLabel="Configurações, Fases e Exportação">
      <div
        className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center bg-slate-950/85 px-4 py-6 backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-2xl rounded-3xl border border-slate-700/80 bg-slate-900 p-5 sm:p-6 shadow-2xl my-auto space-y-5 max-h-[90vh] overflow-y-auto">
          {/* Header */}
          <div className="flex items-start justify-between gap-3">
            <div>
              <span className="text-xs uppercase tracking-widest font-semibold text-indigo-400">
                Ciclo de Vida & Controle
              </span>
              <h2 className="mt-0.5 text-lg font-bold text-white flex items-center gap-2">
                <Sliders className="h-5 w-5 text-indigo-400" />
                Perfil, Fase Metabólica & Dados
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar configurações"
              className="p-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-400 hover:text-white transition"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Tabs */}
          <div className="flex gap-1 bg-slate-950/80 border border-slate-800 p-1 rounded-xl w-fit flex-wrap">
            <button
              type="button"
              onClick={() => setTab('phase')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                tab === 'phase' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Perfil & Fase
            </button>
            <button
              type="button"
              onClick={() => setTab('recalc')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                tab === 'recalc' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" /> Check-in IA
            </button>
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                tab === 'history' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <History className="h-3.5 w-3.5" /> Histórico & Exportar
            </button>
          </div>

          {feedback && (
            <div
              role="status"
              className={`p-3 rounded-xl text-xs border flex items-center gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
              }`}
            >
              {feedback.type === 'ok' ? <Check className="h-4 w-4 shrink-0" /> : <AlertCircle className="h-4 w-4 shrink-0" />}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* ── Tab 1: Perfil & Transição de Fase ────────────────────────────── */}
          {tab === 'phase' && (
            <form onSubmit={handleSaveSettings} className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label htmlFor="cfg-age" className="block text-[11px] uppercase text-slate-400 mb-1">
                    Idade
                  </label>
                  <input
                    id="cfg-age"
                    type="number"
                    min="12"
                    max="110"
                    required
                    className={INPUT_CLASS}
                    value={age}
                    onChange={(e) => setAge(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="cfg-height" className="block text-[11px] uppercase text-slate-400 mb-1">
                    Altura (cm)
                  </label>
                  <input
                    id="cfg-height"
                    type="number"
                    min="100"
                    max="250"
                    required
                    className={INPUT_CLASS}
                    value={height}
                    onChange={(e) => setHeight(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="cfg-gender" className="block text-[11px] uppercase text-slate-400 mb-1">
                    Sexo
                  </label>
                  <select
                    id="cfg-gender"
                    className={INPUT_CLASS}
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                  >
                    <option value="M">Masculino</option>
                    <option value="F">Feminino</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cfg-activity" className="block text-[11px] uppercase text-slate-400 mb-1">
                    NEAT
                  </label>
                  <select
                    id="cfg-activity"
                    className={INPUT_CLASS}
                    value={activityLevel}
                    onChange={(e) => setActivityLevel(e.target.value)}
                  >
                    <option value="1.2">1.2 (Sedentário)</option>
                    <option value="1.375">1.375 (Leve)</option>
                    <option value="1.55">1.55 (Moderado)</option>
                    <option value="1.725">1.725 (Alto)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="cfg-goal" className="block text-[11px] uppercase text-slate-400 mb-1">
                    Fase / Objetivo Atual
                  </label>
                  <select
                    id="cfg-goal"
                    className={INPUT_CLASS}
                    value={goal}
                    onChange={(e) => handleGoalChange(e.target.value)}
                  >
                    <option value="loss">Definição / Déficit</option>
                    <option value="maintenance">Manutenção Metabólica</option>
                    <option value="gain">Hipertrofia / Superávit</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="cfg-rate" className="block text-[11px] uppercase text-slate-400 mb-1">
                    Ritmo Semanal (kg/sem)
                  </label>
                  <input
                    id="cfg-rate"
                    type="number"
                    step="0.05"
                    min={goal === 'gain' ? '0.05' : goal === 'maintenance' ? '0' : '-1.5'}
                    max={goal === 'loss' ? '-0.05' : goal === 'maintenance' ? '0' : '1.0'}
                    disabled={goal === 'maintenance'}
                    className={`${INPUT_CLASS} disabled:opacity-50`}
                    value={weeklyRate}
                    onChange={(e) => setWeeklyRate(e.target.value)}
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-3">
                <p className="text-xs font-semibold text-slate-300">Meta Calórica Base ({settings.currentCalorieTarget} kcal atual)</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setTargetMode('keep')}
                    className={`p-2.5 rounded-xl border text-left transition ${
                      targetMode === 'keep'
                        ? 'bg-indigo-500/20 border-indigo-400 text-white'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <strong className="block">Manter meta atual</strong>
                    <span className="text-[11px] opacity-80">Motor semanal ajusta</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetMode('recalculate')}
                    className={`p-2.5 rounded-xl border text-left transition ${
                      targetMode === 'recalculate'
                        ? 'bg-emerald-500/20 border-emerald-400 text-white'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <strong className="block">Recalcular p/ nova fase</strong>
                    <span className="text-[11px] opacity-80">Mifflin + BMR bounds</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetMode('manual')}
                    className={`p-2.5 rounded-xl border text-left transition ${
                      targetMode === 'manual'
                        ? 'bg-amber-500/20 border-amber-400 text-white'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    <strong className="block">Definir manual</strong>
                    <span className="text-[11px] opacity-80">Valor exato (kcal)</span>
                  </button>
                </div>

                {targetMode === 'manual' && (
                  <div>
                    <label htmlFor="cfg-manual-target" className="block text-[11px] uppercase text-slate-400 mb-1">
                      Nova Meta Calórica Base (kcal)
                    </label>
                    <input
                      id="cfg-manual-target"
                      type="number"
                      min="1200"
                      max="6000"
                      step="10"
                      required
                      className={INPUT_CLASS}
                      value={manualTarget}
                      onChange={(e) => setManualTarget(e.target.value)}
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition"
                >
                  Fechar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50"
                >
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  {saving ? 'Salvando...' : 'Salvar Alterações'}
                </button>
              </div>
            </form>
          )}

          {/* ── Tab 2: Check-in / Recalibração Manual ────────────────────────── */}
          {tab === 'recalc' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-indigo-500/25 bg-indigo-950/20 p-4 space-y-2">
                <h3 className="text-sm font-bold text-indigo-200 flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-indigo-400" />
                  Executar Árbitro de Recalibração Semanal
                </h3>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Avalia sua janela dos últimos 14–21 dias (tendência EWMA temporal, TDEE empírico base, aderência e sono/estresse) e decide se há evidência suficiente para ajustar sua meta em até ±200 kcal. Respeita a trava mínima de 3 dias entre ajustes.
                </p>
                <div className="pt-2">
                  <button
                    type="button"
                    onClick={handleRunManualRecalibration}
                    disabled={recalibrating}
                    className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-emerald-600 hover:from-indigo-500 hover:to-emerald-500 text-white text-xs font-bold transition flex items-center gap-2 disabled:opacity-50"
                  >
                    {recalibrating ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Analisando 14–21 dias...
                      </>
                    ) : (
                      <>
                        <RefreshCw className="h-4 w-4" /> Rodar Check-in Agora
                      </>
                    )}
                  </button>
                </div>
              </div>

              {recalibOutput && (
                <div className="rounded-2xl border border-slate-700 bg-slate-950/70 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">
                      {recalibOutput.applied
                        ? `Meta ajustada: ${recalibOutput.previousTarget} → ${recalibOutput.newTarget} kcal (${recalibOutput.delta > 0 ? '+' : ''}${recalibOutput.delta})`
                        : `Meta mantida em ${recalibOutput.newTarget} kcal`}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 uppercase text-[10px]">
                      Confiança: {recalibOutput.confidence}
                    </span>
                  </div>
                  <p className="text-slate-300 leading-relaxed">{recalibOutput.reasoning}</p>
                </div>
              )}
            </div>
          )}

          {/* ── Tab 3: Histórico de Metas & Exportação ───────────────────────── */}
          {tab === 'history' && (
            <div className="space-y-4">
              {/* Exportação */}
              <div className="rounded-2xl border border-emerald-500/25 bg-emerald-950/15 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                    Portabilidade de Dados (Backup)
                  </h3>
                  <p className="text-xs text-slate-300 mt-0.5">
                    Baixe todo o seu histórico de registros, metas e relatórios em JSON ou CSV.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <a
                    href="/api/export?format=csv"
                    download
                    className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    <Download className="h-3.5 w-3.5" /> CSV
                  </a>
                  <a
                    href="/api/export?format=json"
                    download
                    className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    <Download className="h-3.5 w-3.5" /> JSON
                  </a>
                </div>
              </div>

              {/* TargetHistory */}
              <div className="space-y-2">
                <h3 className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                  Histórico de Alterações de Meta
                </h3>
                {loadingHistory ? (
                  <p className="text-xs text-slate-400 py-4 text-center">Carregando histórico...</p>
                ) : history.length === 0 ? (
                  <p className="text-xs text-slate-400 py-4 text-center bg-slate-950/50 rounded-xl border border-slate-800">
                    Nenhuma alteração registrada ainda. As próximas recalibrações e trocas de fase aparecerão aqui.
                  </p>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {history.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-bold text-white">
                            {item.previousTarget !== null ? `${item.previousTarget} → ` : ''}
                            {item.newTarget} kcal
                            {item.delta !== 0 && (
                              <span
                                className={`ml-1.5 ${
                                  item.delta > 0 ? 'text-emerald-400' : 'text-sky-400'
                                }`}
                              >
                                ({item.delta > 0 ? '+' : ''}{item.delta})
                              </span>
                            )}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 text-[10px] font-semibold">
                              {REASON_LABELS[item.reason] || item.reason}
                            </span>
                            <span className="text-slate-400 text-[11px]">
                              {new Date(item.createdAt).toLocaleDateString('pt-BR')}
                            </span>
                          </div>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Fase: {GOAL_LABELS[item.goal] || item.goal} ({item.weeklyRate > 0 ? '+' : ''}{item.weeklyRate} kg/sem)
                        </div>
                        {item.reasoning && (
                          <p className="text-slate-300 text-[11px] leading-relaxed">{item.reasoning}</p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}
