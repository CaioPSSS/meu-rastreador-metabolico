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
  Users,
  UserPlus,
  KeyRound,
  Mail,
  Shield,
} from 'lucide-react';
import ModalPortal from './ModalPortal';
import { CurrentUser, Settings } from '@/app/hooks/useMetabolicData';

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

interface ManagedUser {
  id: string;
  name: string;
  email: string;
  role: 'owner' | 'member';
  isActive: boolean;
  createdAt: string;
}

interface SettingsPhaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: Settings;
  currentUser: CurrentUser;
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
  currentUser,
  onUpdated,
}: SettingsPhaseModalProps) {
  const [tab, setTab] = useState<'phase' | 'recalc' | 'history' | 'users'>('phase');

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

  // Conta pessoal / troca de senha
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);

  // Gestão de Usuários (somente Owner)
  const [usersList, setUsersList] = useState<ManagedUser[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [creatingUser, setCreatingUser] = useState(false);
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');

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

  const loadUsers = async () => {
    if (currentUser.role !== 'owner') return;
    setLoadingUsers(true);
    try {
      const res = await fetch('/api/users', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        setUsersList(Array.isArray(data?.users) ? data.users : []);
      }
    } catch (err) {
      console.error('Erro ao carregar usuários:', err);
    } finally {
      setLoadingUsers(false);
    }
  };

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

  const handleChangeOwnPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword || !newPassword) return;
    setSavingPassword(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/users/${currentUser.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao alterar senha.');
      setCurrentPassword('');
      setNewPassword('');
      setFeedback({ type: 'ok', text: 'Sua senha pessoal foi atualizada com sucesso.' });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao alterar senha.',
      });
    } finally {
      setSavingPassword(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingUser(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newUserName,
          email: newUserEmail,
          password: newUserPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao criar usuário.');
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setFeedback({
        type: 'ok',
        text: `Usuário ${data.user.email} criado! Já pode entrar e receber treinos do Personal Trainer automaticamente.`,
      });
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao cadastrar usuário.',
      });
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleActive = async (user: ManagedUser) => {
    setFeedback(null);
    try {
      const res = await fetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ isActive: !user.isActive }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao alterar status.');
      await loadUsers();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao atualizar status do usuário.',
      });
    }
  };

  const handleAdminResetPassword = async (userId: string) => {
    if (resetPasswordValue.trim().length < 6) {
      setFeedback({ type: 'err', text: 'A nova senha deve ter pelo menos 6 caracteres.' });
      return;
    }
    setFeedback(null);
    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newPassword: resetPasswordValue }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha ao redefinir senha.');
      setResetUserId(null);
      setResetPasswordValue('');
      setFeedback({ type: 'ok', text: `Senha redefinida para ${data.user.email}.` });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Erro ao redefinir senha.',
      });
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
                Perfil, Fase Metabólica & Conta
              </h2>
              <p className="text-[11px] text-slate-400 mt-1 flex items-center gap-1.5 flex-wrap">
                <Mail className="h-3 w-3 text-emerald-400" />
                <span>{currentUser.email}</span>
                <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 uppercase text-[10px]">
                  {currentUser.role === 'owner' ? 'Owner' : 'Membro'}
                </span>
              </p>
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
            <button
              type="button"
              onClick={() => {
                setTab('users');
                if (currentUser.role === 'owner') {
                  void loadUsers();
                }
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
                tab === 'users' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              {currentUser.role === 'owner' ? 'Gestão de Usuários' : 'Minha Conta'}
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

          {/* ── Tab 4: Minha Conta & Gestão de Usuários (Owner) ──────────────── */}
          {tab === 'users' && (
            <div className="space-y-5">
              {/* Alterar senha própria */}
              <form
                onSubmit={handleChangeOwnPassword}
                className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-emerald-400" /> Alterar Minha Senha
                  </h3>
                  <span className="text-[11px] text-emerald-300 flex items-center gap-1">
                    <Shield className="h-3 w-3" /> Conta pareada por e-mail
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="own-current-pw" className="block text-[11px] uppercase text-slate-400 mb-1">
                      Senha Atual
                    </label>
                    <input
                      id="own-current-pw"
                      type="password"
                      required
                      className={INPUT_CLASS}
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="own-new-pw" className="block text-[11px] uppercase text-slate-400 mb-1">
                      Nova Senha
                    </label>
                    <input
                      id="own-new-pw"
                      type="password"
                      required
                      minLength={6}
                      placeholder="Mínimo 6 caracteres"
                      className={INPUT_CLASS}
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingPassword}
                    className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold transition disabled:opacity-50"
                  >
                    {savingPassword ? 'Atualizando...' : 'Atualizar Minha Senha'}
                  </button>
                </div>
              </form>

              {currentUser.role === 'owner' && (
                <>
                  <div className="rounded-2xl border border-indigo-500/30 bg-indigo-950/20 p-3.5 text-xs text-indigo-200 leading-relaxed">
                    <strong>Pareamento automático com Personal Trainer:</strong> Ao cadastrar o 2º usuário, utilize{' '}
                    <strong>exatamente o mesmo endereço de e-mail</strong> que ele(a) usa no app Personal Trainer. Cada
                    conta tem metas, refeições, pesos e treinos 100% isolados.
                  </div>

                  <form
                    onSubmit={handleCreateUser}
                    className="rounded-2xl border border-slate-800 bg-slate-950/60 p-4 space-y-3"
                  >
                    <h3 className="text-xs font-bold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                      <UserPlus className="h-3.5 w-3.5" /> Cadastrar Novo Usuário
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label htmlFor="new-user-name" className="block text-[11px] uppercase text-slate-400 mb-1">
                          Nome
                        </label>
                        <input
                          id="new-user-name"
                          type="text"
                          required
                          placeholder="Nome completo"
                          className={INPUT_CLASS}
                          value={newUserName}
                          onChange={(e) => setNewUserName(e.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor="new-user-email" className="block text-[11px] uppercase text-slate-400 mb-1">
                          E-mail (igual ao Personal Trainer)
                        </label>
                        <input
                          id="new-user-email"
                          type="email"
                          required
                          placeholder="usuario2@exemplo.com"
                          className={INPUT_CLASS}
                          value={newUserEmail}
                          onChange={(e) => setNewUserEmail(e.target.value)}
                        />
                      </div>
                      <div>
                        <label htmlFor="new-user-pw" className="block text-[11px] uppercase text-slate-400 mb-1">
                          Senha Inicial
                        </label>
                        <input
                          id="new-user-pw"
                          type="password"
                          required
                          minLength={6}
                          placeholder="Mínimo 6 caracteres"
                          className={INPUT_CLASS}
                          value={newUserPassword}
                          onChange={(e) => setNewUserPassword(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={creatingUser}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {creatingUser ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                        {creatingUser ? 'Cadastrando...' : 'Criar Usuário'}
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2">
                    <h3 className="text-xs uppercase tracking-wider font-semibold text-slate-400">
                      Usuários Cadastrados ({usersList.length})
                    </h3>
                    {loadingUsers ? (
                      <p className="text-xs text-slate-400 py-3 text-center">Carregando usuários...</p>
                    ) : (
                      <div className="space-y-2">
                        {usersList.map((u) => (
                          <div
                            key={u.id}
                            className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 flex flex-col gap-2"
                          >
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div>
                                <div className="text-xs font-bold text-white flex items-center gap-2">
                                  <span>{u.name}</span>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[10px] uppercase ${
                                      u.role === 'owner'
                                        ? 'bg-indigo-500/20 text-indigo-300'
                                        : 'bg-slate-800 text-slate-300'
                                    }`}
                                  >
                                    {u.role}
                                  </span>
                                  {!u.isActive && (
                                    <span className="px-2 py-0.5 rounded-full text-[10px] bg-rose-500/20 text-rose-300">
                                      Inativo
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-400">{u.email}</div>
                              </div>

                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResetUserId(resetUserId === u.id ? null : u.id);
                                    setResetPasswordValue('');
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium transition"
                                >
                                  Redefinir Senha
                                </button>
                                {u.role !== 'owner' && (
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleActive(u)}
                                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium transition ${
                                      u.isActive
                                        ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300'
                                        : 'bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300'
                                    }`}
                                  >
                                    {u.isActive ? 'Desativar' : 'Reativar'}
                                  </button>
                                )}
                              </div>
                            </div>

                            {resetUserId === u.id && (
                              <div className="flex items-center gap-2 pt-1">
                                <input
                                  type="password"
                                  minLength={6}
                                  placeholder="Nova senha (mín. 6 caracteres)"
                                  className={INPUT_CLASS}
                                  value={resetPasswordValue}
                                  onChange={(e) => setResetPasswordValue(e.target.value)}
                                />
                                <button
                                  type="button"
                                  onClick={() => void handleAdminResetPassword(u.id)}
                                  className="px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shrink-0"
                                >
                                  Salvar
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}
