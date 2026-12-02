'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Bell, Flame, Zap, LogOut, Sliders, RefreshCw } from 'lucide-react';
import OnboardingForm from './OnboardingForm';
import DailyEntryForm from './DailyEntryForm';
import RecentHistoryTable from './RecentHistoryTable';
import MealTracker, { MealTotals } from './meals/MealTracker';
import ModalPortal from './ModalPortal';
import AiReportViewer from './AiReportViewer';
import SettingsPhaseModal from './SettingsPhaseModal';
import ReportsArchiveModal from './ReportsArchiveModal';
import CatchUpBanner from './retrospective/CatchUpBanner';
import RetrospectiveLogModal from './retrospective/RetrospectiveLogModal';
import BatchRetrospectiveModal from './retrospective/BatchRetrospectiveModal';
import { useMetabolicData, CurrentUser, Log, Settings, LogFormState, SetupFormState } from '@/app/hooks/useMetabolicData';
import { getDaysAgoLocalISODate, getLocalISODate, getYesterdayLocalISODate } from '@/lib/dateUtils';
import { average, calcStreak, clamp, CALORIE_COMPLIANCE_MARGIN } from '@/lib/chartUtils';
import { getExerciseCalorieSummary } from '@/lib/metabolicAlgo';
import {
  LOGGING_MODE_META,
  isEstimatedLoggingMode,
  normalizeAdherenceScaleConfig,
  normalizeLoggingMode,
} from '@/lib/retrospectiveConfig';

const MetabolicCharts = dynamic(() => import('./MetabolicCharts'), {
  ssr: false,
  loading: () => (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-28 rounded-3xl animate-shimmer" />
        ))}
      </div>
      <div className="h-80 rounded-3xl animate-shimmer" />
    </div>
  ),
});

interface DashboardClientProps {
  currentUser: CurrentUser;
  initialSettings: Settings | null;
  initialLogs: Log[];
  initialInsights: string[];
}

const initialSetupForm: SetupFormState = {
  age: '',
  height: '',
  weight: '',
  gender: 'M',
  activityLevel: '1.375',
  goal: 'loss',
  weeklyRate: '-0.5',
};

const EMPTY_LOG_FORM_BASE: Omit<LogFormState, 'date'> = {
  weight: '',
  caloriesBurned: '',
  trainingType: 'Descanso',
  sleepHours: '',
  waterIntake: '',
  stressLevel: '3',
  mood: 'Regular',
  waistCircumference: '',
};

function buildLogFormForDate(targetDate: string, logsList: Log[]): LogFormState {
  const dayLog = logsList.find((l) => l.date === targetDate);
  if (!dayLog) {
    return { ...EMPTY_LOG_FORM_BASE, date: targetDate };
  }
  return {
    date: dayLog.date,
    weight: dayLog.weight?.toString() || '',
    caloriesBurned: dayLog.caloriesBurned?.toString() || '',
    trainingType: dayLog.trainingType || 'Descanso',
    sleepHours: dayLog.sleepHours?.toString() || '',
    waterIntake: dayLog.waterIntake?.toString() || '',
    stressLevel: dayLog.stressLevel?.toString() || '3',
    mood: dayLog.mood || 'Regular',
    waistCircumference: dayLog.waistCircumference?.toString() || '',
  };
}

interface AiReportSummary {
  id: string;
  createdAt: string;
  content: string;
  isRead: boolean;
}

// ── Cálculo do countdown de próximo recálculo ────────────────────────────────
function calcDaysToRecalc(lastRecalcAt: string | null): number | null {
  if (!lastRecalcAt) return null;
  const ms = new Date().getTime() - new Date(lastRecalcAt).getTime();
  const daysSince = Math.floor(ms / 86_400_000);
  const remaining = 7 - daysSince;
  return remaining > 0 ? remaining : 0;
}

// ── Componente de Loading Animado ────────────────────────────────────────────
function LoadingScreen() {
  return (
    <div className="flex flex-col items-center justify-center min-h-screen gap-4">
      <div className="flex gap-1.5">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="w-2 h-8 rounded-full bg-emerald-500/60"
            style={{ animation: `softPulse 1.2s ease-in-out ${i * 0.15}s infinite` }}
          />
        ))}
      </div>
      <p className="text-slate-400 text-sm tracking-widest uppercase">Sincronizando dados metabólicos</p>
    </div>
  );
}

// ── Barra de Progresso Calórica ──────────────────────────────────────────────
function CalorieProgressBar({
  consumed,
  target,
  log,
  date,
  loggingMode,
}: {
  consumed: number | null;
  target: number;
  log?: Log | null;
  date: string;
  loggingMode?: string | null;
}) {
  if (consumed === null) return null;

  const mode = normalizeLoggingMode(loggingMode);
  const isEstimated = isEstimatedLoggingMode(mode);

  const exercise = getExerciseCalorieSummary(log);
  const exerciseBonus = exercise.dietCredit;
  const adjustedTarget = target + exerciseBonus;

  const pct = clamp(Math.round((consumed / adjustedTarget) * 100), 0, 120);
  const isOver = consumed > adjustedTarget * 1.1;
  const isNear = consumed > adjustedTarget * 0.9;

  const barColor = isOver
    ? 'bg-rose-500'
    : isNear
    ? 'bg-amber-400'
    : 'bg-emerald-400';

  const textColor = isOver ? 'text-rose-400' : isNear ? 'text-amber-300' : 'text-emerald-300';

  const todayStr = getLocalISODate();
  const yesterdayStr = getYesterdayLocalISODate();

  let dayLabel = `(${date})`;
  if (date === todayStr) {
    dayLabel = 'hoje';
  } else if (date === yesterdayStr) {
    dayLabel = 'ontem';
  }

  return (
    <div className="px-1 animate-fade-in-up" style={{ animationDelay: '0.1s' }}>
      <div className="flex items-center justify-between mb-1.5 text-xs text-slate-400 gap-2 flex-wrap">
        <span className="uppercase tracking-wider flex items-center gap-1.5">
          Calorias {dayLabel}
          {isEstimated && (
            <span className="text-[10px] normal-case px-1.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 font-semibold">
              {LOGGING_MODE_META[mode].shortLabel}
            </span>
          )}
        </span>
        <span className={`font-semibold ${textColor}`}>
          {isEstimated ? '~' : ''}{consumed.toLocaleString('pt-BR')} / {adjustedTarget.toLocaleString('pt-BR')} kcal
          {exerciseBonus > 0 && (
            <span className="text-orange-400 font-normal ml-1.5 text-[11px]">
              (+{exerciseBonus} líquido de treino{exercise.grossCalories > exerciseBonus ? ` · ${exercise.grossCalories} bruto` : ''})
            </span>
          )}
          <span className="ml-2 text-slate-500">({pct}%)</span>
        </span>
      </div>
      <div className="h-2 w-full bg-slate-800 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-700 ease-out ${barColor} ${isEstimated ? 'opacity-80' : ''}`}
          style={{ width: `${Math.min(pct, 100)}%` }}
        />
      </div>
    </div>
  );
}

// ── KPI Badge ────────────────────────────────────────────────────────────────
function StreakBadge({ streak }: { streak: number }) {
  if (streak === 0) return null;
  return (
    <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/10 border border-amber-500/25 text-amber-300 text-sm font-semibold">
      <Flame className="h-4 w-4" />
      <span>{streak}d</span>
    </div>
  );
}

function RecalcBadge({ daysToRecalc }: { daysToRecalc: number | null }) {
  if (daysToRecalc === null) return null;
  const urgent = daysToRecalc <= 1;
  return (
    <div
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border ${
        urgent
          ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300'
          : 'bg-slate-700/50 border-slate-600/40 text-slate-400'
      }`}
    >
      <Zap className="h-3.5 w-3.5" />
      {daysToRecalc === 0 ? 'Recálculo pendente' : `Recálculo em ${daysToRecalc}d`}
    </div>
  );
}

// ── Macro do Dia Mais Recente ────────────────────────────────────────────────
function TodayMacroBar({ log }: { log: Log }) {
  const isEstimated = isEstimatedLoggingMode(log.loggingMode);
  const exercise = getExerciseCalorieSummary(log);
  const items = [
    log.caloriesConsumed !== null && { label: 'Kcal', value: `${isEstimated ? '~' : ''}${log.caloriesConsumed}`, color: isEstimated ? 'text-amber-300' : 'text-emerald-400' },
    log.proteinConsumed !== null && { label: 'Proteína', value: `${isEstimated ? '~' : ''}${log.proteinConsumed}g`, color: 'text-blue-400' },
    log.sleepHours !== null && { label: 'Sono', value: `${log.sleepHours}h`, color: 'text-violet-400' },
    log.waterIntake !== null && { label: 'Água', value: `${log.waterIntake}ml`, color: 'text-cyan-400' },
    log.weight !== null && { label: 'Peso', value: `${log.weight}kg`, color: 'text-sky-300' },
    exercise.grossCalories > 0 && {
      label: 'Treino',
      value: `${exercise.grossCalories} bruto / +${exercise.dietCredit} líquido${log.trainingType && log.trainingType !== 'Descanso' ? ` (${log.trainingType})` : ''}`,
      color: 'text-orange-400',
    },
  ].filter(Boolean) as { label: string; value: string; color: string }[];

  if (items.length === 0) return null;

  const todayStr = getLocalISODate();
  const yesterdayStr = getYesterdayLocalISODate();

  let dayLabel = log.date;
  if (log.date === todayStr) {
    dayLabel = 'Hoje';
  } else if (log.date === yesterdayStr) {
    dayLabel = 'Ontem';
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs px-1">
      <span className="text-slate-500 uppercase tracking-wider">
        {dayLabel} —
      </span>
      {items.map((item) => (
        <span key={item.label} className="flex items-center gap-1">
          <span className="text-slate-500">{item.label}:</span>
          <span className={`font-semibold ${item.color}`}>{item.value}</span>
        </span>
      ))}
    </div>
  );
}

// ── Componente Principal ─────────────────────────────────────────────────────
export default function DashboardClient({
  currentUser,
  initialSettings,
  initialLogs,
  initialInsights,
}: DashboardClientProps) {
  const { settings, logs, insights, loading, error, refresh, addLog } = useMetabolicData(
    initialSettings,
    initialLogs,
    initialInsights,
  );

  const [setupForm, setSetupForm] = useState<SetupFormState>(initialSetupForm);
  const [logForm, setLogForm] = useState<LogFormState>(() =>
    buildLogFormForDate(getLocalISODate(), initialLogs)
  );
  const [mealTotals, setMealTotals] = useState<MealTotals | null>(null);
  const [clientMessage, setClientMessage] = useState({ type: '', text: '' });
  const [isEditing, setIsEditing] = useState(false);
  const [unreadReport, setUnreadReport] = useState<AiReportSummary | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showReportsArchive, setShowReportsArchive] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSavingForm, setIsSavingForm] = useState(false);

  // Estados do Sistema Retrospectivo & Retomada (Catch-up)
  const [retrospectiveDate, setRetrospectiveDate] = useState<string | null>(null);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [catchUpDismissed, setCatchUpDismissed] = useState(false);

  const handleLogFormChange = (nextForm: LogFormState) => {
    if (nextForm.date !== logForm.date) {
      setIsEditing(false);
      setLogForm(buildLogFormForDate(nextForm.date, logs));
    } else {
      setLogForm(nextForm);
    }
  };

  const handleDateChange = (newDate: string) => {
    setIsEditing(false);
    setLogForm(buildLogFormForDate(newDate, logs));
  };

  useEffect(() => {
    const loadUnreadReport = async () => {
      try {
        const response = await fetch('/api/reports/unread');
        if (!response.ok) return;
        const data = await response.json();
        setUnreadReport(data.report ?? null);
      } catch (err) {
        console.error('Falha ao buscar relatório não lido.', err);
      }
    };
    void loadUnreadReport();
  }, []);

  // ── Computações derivadas ─────────────────────────────────────────────────
  const recentLogs = logs.slice(0, 7);
  const recentCalories = recentLogs.map((l) => l.caloriesConsumed).filter((c): c is number => c !== null);
  const recentSleep = recentLogs.map((l) => l.sleepHours).filter((s): s is number => s !== null);
  const recentWater = recentLogs.map((l) => l.waterIntake).filter((w): w is number => w !== null);
  const recentStress = recentLogs.map((l) => l.stressLevel).filter((s): s is number => s !== null);
  const recentWeights = recentLogs.map((l) => l.weight).filter((w): w is number => w !== null);

  const streak = calcStreak(logs);
  const daysToRecalc = settings ? calcDaysToRecalc(settings.lastRecalcAt) : null;

  // Baseline de proteína a partir dos dias exatos (para estimativas retrospectivas)
  const baselineProteinG = useMemo(() => {
    const exactProteins = logs
      .filter((l) => normalizeLoggingMode(l.loggingMode) === 'tracked' && l.proteinConsumed !== null && l.proteinConsumed > 0)
      .slice(0, 14)
      .map((l) => l.proteinConsumed as number);
    return exactProteins.length > 0 ? Math.round(average(exactProteins)) : null;
  }, [logs]);

  // Detecta dias recentes (de ontem até 14 dias atrás) sem registro nutricional,
  // respeitando a data do primeiro log histórico para não acusar dias antes de começar o app.
  const missingRecentDates = useMemo(() => {
    if (logs.length === 0) return [];
    const oldestLogDate = logs.reduce(
      (min, l) => (l.date < min ? l.date : min),
      logs[0].date,
    );
    const logsByDate = new Map(logs.map((l) => [l.date, l]));
    const missing: string[] = [];

    for (let daysAgo = 1; daysAgo <= 14; daysAgo++) {
      const iso = getDaysAgoLocalISODate(daysAgo);
      if (iso < oldestLogDate) break;
      const entry = logsByDate.get(iso);
      if (!entry || entry.caloriesConsumed === null) {
        missing.push(iso);
      }
    }
    return missing;
  }, [logs]);

  // Procura o log mais recente que tenha calorias registradas (inclusive jejum 0 kcal).
  const latestLogWithNutrition = logs.find((l) => l.caloriesConsumed !== null) ?? logs[0] ?? null;
  const latestLog = logs[0] ?? null;
  const latestKnownWeight =
    logs.find((l) => typeof l.weight === 'number' && Number.isFinite(l.weight) && l.weight > 0)?.weight ?? null;
  const activeCalories = latestLogWithNutrition?.caloriesConsumed ?? null;
  const activeCaloriesDate = latestLogWithNutrition?.date ?? (latestLog?.date || getLocalISODate());

  // Busca caloriesBurned do dia selecionado para o MealTracker
  const selectedMealDate = logForm.date || getLocalISODate();
  const selectedDayLog = logs.find((l) => l.date === selectedMealDate) ?? null;
  const selectedDayCaloriesBurned = selectedDayLog?.caloriesBurned ?? null;

  const todayIso = getLocalISODate();
  const todayLog = logs.find((l) => l.date === todayIso);
  const todayExerciseSummary = getExerciseCalorieSummary(todayLog);
  const todayExerciseBonus = todayExerciseSummary.dietCredit;

  // ── Alertas clínicos ──────────────────────────────────────────────────────
  const alerts: string[] = [];

  if (settings && recentCalories.length >= 3) {
    const avgCal = average(recentCalories);
    const recentExerciseBonuses = recentLogs.map((l) => getExerciseCalorieSummary(l).dietCredit);
    const avgExerciseBonus = recentExerciseBonuses.length > 0 ? average(recentExerciseBonuses) : 0;
    const effectiveTarget = settings.currentCalorieTarget + avgExerciseBonus;

    if (avgCal > effectiveTarget + CALORIE_COMPLIANCE_MARGIN) {
      alerts.push('A ingestão média está acima da meta ajustada com treinos. Revisite o planejamento das refeições.');
    } else if (avgCal < effectiveTarget - CALORIE_COMPLIANCE_MARGIN) {
      alerts.push('A ingestão média está abaixo do alvo ajustado para treinos. Revise a consistência e a recuperação.');
    }
  }
  if (recentSleep.length >= 3 && average(recentSleep) < 7) {
    alerts.push('O sono da semana está abaixo de 7 horas. Isso pode prejudicar a recuperação.');
  }
  if (recentWater.length >= 3 && average(recentWater) < 2000) {
    alerts.push('A hidratação média está baixa. Um ajuste de água pode melhorar o desempenho.');
  }
  if (recentStress.length >= 3 && average(recentStress) >= 4) {
    alerts.push('O estresse da semana está alto. Uma rotina mais leve pode ajudar.');
  }
  if (recentWeights.length === 0) {
    alerts.push('Ainda não há pesos recentes para avaliar a tendência.');
  }

  // ── Handlers ──────────────────────────────────────────────────────────────
  const handleSetupSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSavingForm) return;
    setIsSavingForm(true);
    setClientMessage({ type: '', text: '' });
    try {
      const res = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(setupForm),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Falha ao salvar configuração inicial.');
      }
      await refresh();
    } catch (err) {
      setClientMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Erro ao salvar configuração inicial.',
      });
    } finally {
      setIsSavingForm(false);
    }
  };

  const resetLogForm = () => {
    const today = getLocalISODate();
    setLogForm(buildLogFormForDate(today, logs));
    setIsEditing(false);
    setClientMessage({ type: '', text: '' });
  };

  const handleEditLog = (log: Log) => {
    setLogForm({
      date: log.date,
      weight: log.weight?.toString() || '',
      caloriesBurned: log.caloriesBurned?.toString() || '',
      trainingType: log.trainingType || 'Descanso',
      sleepHours: log.sleepHours?.toString() || '',
      waterIntake: log.waterIntake?.toString() || '',
      stressLevel: log.stressLevel?.toString() || '3',
      mood: log.mood || 'Regular',
      waistCircumference: log.waistCircumference?.toString() || '',
    });
    setIsEditing(true);
    setClientMessage({ type: 'info', text: `Modo de edição ativado para ${log.date}.` });
    const formEl = document.getElementById('daily-entry-form');
    if (formEl) {
      formEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleLogSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSavingForm) return;
    setIsSavingForm(true);
    setClientMessage({ type: '', text: '' });

    try {
      await addLog(logForm);
      setClientMessage({
        type: 'success',
        text: isEditing ? 'Registro atualizado com sucesso.' : 'Dados salvos com sucesso!',
      });
      setIsEditing(false);
    } catch {
      setClientMessage({ type: 'error', text: 'Falha ao salvar o registro. Verifique a conexão e tente novamente.' });
    } finally {
      setIsSavingForm(false);
    }
  };

  const handleCloseReport = async () => {
    if (!unreadReport || isSubmitting) return;
    setIsSubmitting(true);
    try {
      await fetch(`/api/reports/${unreadReport.id}/read`, { method: 'POST' });
    } catch (err) {
      console.error('Falha ao marcar relatório como lido.', err);
    } finally {
      setShowModal(false);
      setUnreadReport(null);
      setIsSubmitting(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      window.location.href = '/login';
    }
  };

  // ── Estados de erro / loading / onboarding ────────────────────────────────
  if (loading) return <LoadingScreen />;

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4 px-4 text-center">
        <p className="text-lg font-semibold text-rose-400">{error}</p>
        <button
          type="button"
          onClick={() => void refresh()}
          className="px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-semibold flex items-center gap-2 transition"
        >
          <RefreshCw className="h-4 w-4" /> Tentar novamente
        </button>
      </div>
    );
  }

  if (!settings) {
    return <OnboardingForm setupForm={setupForm} setSetupForm={setSetupForm} onSubmit={handleSetupSubmit} />;
  }

  const normalizedScaleConfig = normalizeAdherenceScaleConfig(settings.adherenceScaleConfig);
  const retrospectiveDayLog = retrospectiveDate
    ? logs.find((l) => l.date === retrospectiveDate) ?? null
    : null;
  // Passa null para o modal buscar via GET /api/meals (read-only) de forma autoritativa sem race condition de troca de data
  const retrospectiveTrackedTotals = null;

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">

      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <header className="glass-card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h1 className="text-3xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 via-emerald-400 to-cyan-400">
              Metabolic Tracker
            </h1>
            <p className="text-slate-400 text-xs mt-0.5 tracking-wide flex items-center gap-2 flex-wrap">
              <span>Motor híbrido adaptativo · Controle metabólico diário</span>
              <span className="px-2 py-0.5 rounded-full bg-slate-800/80 border border-slate-700 text-slate-300 text-[11px]">
                {currentUser.name} ({currentUser.email})
              </span>
            </p>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <StreakBadge streak={streak} />
            <RecalcBadge daysToRecalc={daysToRecalc} />

            {/* Sino de relatório (abre não lido ou arquivo completo de relatórios IA) */}
            <button
              type="button"
              onClick={() => {
                if (unreadReport !== null) {
                  setShowModal(true);
                } else {
                  setShowReportsArchive(true);
                }
              }}
              className="relative rounded-full border border-slate-700/70 bg-slate-900/70 p-2.5 text-slate-200 transition-all hover:border-cyan-400 hover:text-cyan-300 hover:scale-105"
              aria-label={unreadReport ? 'Abrir relatório semanal não lido' : 'Abrir arquivo de relatórios semanais'}
              title={unreadReport ? 'Novo relatório clínico semanal' : 'Histórico de relatórios semanais IA'}
            >
              <Bell className={`h-5 w-5 ${unreadReport ? 'animate-soft-pulse' : ''}`} />
              {unreadReport && (
                <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 animate-soft-pulse" />
              )}
            </button>

            {/* Configurações, Fases, Check-in IA & Exportação */}
            <button
              type="button"
              onClick={() => setShowSettingsModal(true)}
              className="rounded-full border border-slate-700/70 bg-slate-900/70 p-2.5 text-slate-200 transition-all hover:border-indigo-400 hover:text-indigo-300 hover:scale-105"
              aria-label="Configurações, fases metabólicas e exportação"
              title="Perfil, Fase, Check-in IA & Exportar"
            >
              <Sliders className="h-5 w-5" />
            </button>

            {/* Meta calórica */}
            <div className="bg-slate-900/60 border border-emerald-500/20 px-4 py-2.5 rounded-xl text-center shadow-[0_0_15px_rgba(52,211,153,0.07)]">
              <span className="text-xs uppercase text-slate-400 block tracking-wider">Meta Base</span>
              <span className="text-2xl font-black text-emerald-400">
                {settings.currentCalorieTarget.toLocaleString('pt-BR')} kcal
              </span>
              {todayExerciseBonus > 0 && (
                <span className="text-[11px] text-orange-400 block font-medium mt-0.5">
                  Hoje: {(settings.currentCalorieTarget + todayExerciseBonus).toLocaleString('pt-BR')} kcal (+{todayExerciseBonus} liq.)
                </span>
              )}
            </div>

            {/* Botão Sair */}
            <button
              type="button"
              onClick={handleLogout}
              className="rounded-full border border-slate-700/70 bg-slate-900/70 p-2.5 text-slate-400 transition-all hover:border-rose-500/50 hover:text-rose-300"
              aria-label="Encerrar sessão"
              title="Sair"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Barra de progresso calórica + macro do dia */}
        {latestLogWithNutrition && (
          <div className="space-y-2.5 pt-1 border-t border-slate-800/60">
            <CalorieProgressBar
              consumed={activeCalories}
              target={settings.currentCalorieTarget}
              log={latestLogWithNutrition}
              date={activeCaloriesDate}
              loggingMode={latestLogWithNutrition.loggingMode}
            />
            <TodayMacroBar log={latestLogWithNutrition} />
          </div>
        )}
      </header>

      {/* ── Banner de Retomada (Catch-up) para dias recentes sem registro ───── */}
      {!catchUpDismissed && missingRecentDates.length > 0 && (
        <CatchUpBanner
          missingDates={missingRecentDates}
          onOpenBatch={() => setShowBatchModal(true)}
          onDismiss={() => setCatchUpDismissed(true)}
        />
      )}

      {/* ── Modal de Relatório Não Lido ─────────────────────────────────────── */}
      <ModalPortal
        isOpen={showModal && unreadReport !== null}
        onClose={() => setShowModal(false)}
        ariaLabel="Relatório clínico semanal"
      >
        <div
          className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center bg-slate-950/85 px-4 py-8 backdrop-blur-sm"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowModal(false);
          }}
        >
          <div className="w-full max-w-3xl rounded-3xl border border-slate-700 bg-slate-900 p-6 shadow-2xl my-auto">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="text-xs uppercase tracking-[0.3em] text-cyan-300">Análise Clínica Semanal</p>
                <h2 className="mt-2 text-xl font-semibold text-slate-100">Relatório de recuperação e performance</h2>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => {
                    setShowModal(false);
                    setShowReportsArchive(true);
                  }}
                  className="rounded-full border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
                >
                  Ver Arquivo
                </button>
                <button
                  type="button"
                  onClick={handleCloseReport}
                  disabled={isSubmitting}
                  className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-4 py-2 text-sm font-semibold text-cyan-300 transition hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Ciente. Fechar e Arquivar.
                </button>
              </div>
            </div>
            <div className="mt-5 max-h-[70vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-950/70 p-4 sm:p-5">
              <AiReportViewer content={unreadReport?.content} />
            </div>
          </div>
        </div>
      </ModalPortal>

      {/* ── Modal de Arquivo de Relatórios Semanais IA ──────────────────────── */}
      {showReportsArchive && (
        <ReportsArchiveModal
          isOpen={true}
          onClose={() => setShowReportsArchive(false)}
          onReportRead={(id) => {
            if (unreadReport?.id === id) {
              setUnreadReport(null);
            }
          }}
        />
      )}

      {/* ── Modal de Configurações, Fases, Check-in IA & Exportação ─────────── */}
      {showSettingsModal && (
        <SettingsPhaseModal
          key={`${settings.goal}-${settings.currentCalorieTarget}`}
          isOpen={true}
          onClose={() => setShowSettingsModal(false)}
          settings={settings}
          currentUser={currentUser}
          onUpdated={refresh}
        />
      )}

      {/* ── Modais de Registro Retrospectivo ────────────────────────────────── */}
      {retrospectiveDate && (
        <RetrospectiveLogModal
          key={retrospectiveDate}
          isOpen={true}
          onClose={() => setRetrospectiveDate(null)}
          date={retrospectiveDate}
          existingLog={retrospectiveDayLog}
          trackedTotals={retrospectiveTrackedTotals}
          calorieTarget={settings.currentCalorieTarget}
          baselineProteinG={baselineProteinG}
          userWeightKg={latestKnownWeight}
          scaleConfig={normalizedScaleConfig}
          onSaved={refresh}
        />
      )}

      {showBatchModal && (
        <BatchRetrospectiveModal
          isOpen={true}
          onClose={() => setShowBatchModal(false)}
          missingDates={missingRecentDates}
          logs={logs}
          calorieTarget={settings.currentCalorieTarget}
          baselineProteinG={baselineProteinG}
          userWeightKg={latestKnownWeight}
          scaleConfig={normalizedScaleConfig}
          onSaved={refresh}
          onOpenDetailedForDate={(date) => {
            handleDateChange(date);
            setRetrospectiveDate(date);
          }}
        />
      )}

      {/* ── Insights Automáticos ────────────────────────────────────────────── */}
      {insights.length > 0 && (
        <section className="glass-card p-5">
          <h2 className="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-4 flex items-center gap-2">
            <Zap className="h-4 w-4 text-amber-400" />
            Insights Automáticos da Semana
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {insights.map((insight, i) => (
              <p
                key={i}
                className="text-slate-300 text-sm leading-6 pl-3 border-l-2 border-slate-700 animate-fade-in-up"
                style={{ animationDelay: `${i * 0.05}s` }}
              >
                {insight}
              </p>
            ))}
          </div>
        </section>
      )}

      {/* ── Seção de Refeições & Alimentos ─────────────────────────────────── */}
      <MealTracker
        selectedDate={selectedMealDate}
        onDateChange={handleDateChange}
        calorieTarget={settings.currentCalorieTarget}
        userWeight={latestKnownWeight}
        caloriesBurned={selectedDayCaloriesBurned}
        dayLog={selectedDayLog}
        onOpenRetrospective={() => setRetrospectiveDate(selectedMealDate)}
        onMealsUpdated={refresh}
        onTotalsChange={setMealTotals}
      />

      {/* ── Grid Principal: Formulário + Gráficos ──────────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-[420px_1fr] gap-6">
        <DailyEntryForm
          logForm={logForm}
          setLogForm={handleLogFormChange}
          onSubmit={handleLogSubmit}
          onReset={resetLogForm}
          isEditing={isEditing}
          clientMessage={clientMessage}
          alerts={alerts}
          logs={logs}
          mealTotals={mealTotals}
        />

        <MetabolicCharts logs={logs} settings={settings} />
      </div>

      {/* ── Tabela de Histórico ─────────────────────────────────────────────── */}
      <RecentHistoryTable
        logs={logs}
        goal={settings.goal}
        onEditLog={handleEditLog}
        onOpenRetrospective={(date) => {
          handleDateChange(date);
          setRetrospectiveDate(date);
        }}
      />
    </main>
  );
}
