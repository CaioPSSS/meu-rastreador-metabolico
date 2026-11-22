'use client';

import { Dispatch, FormEvent, SetStateAction } from 'react';
import { SetupFormState } from '@/app/hooks/useMetabolicData';

interface OnboardingFormProps {
  setupForm: SetupFormState;
  setSetupForm: Dispatch<SetStateAction<SetupFormState>>;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}

export default function OnboardingForm({ setupForm, setSetupForm, onSubmit }: OnboardingFormProps) {
  const handleGoalChange = (nextGoal: string) => {
    const absRate = Math.abs(Number(setupForm.weeklyRate) || 0.5);
    const nextRate =
      nextGoal === 'maintenance'
        ? '0'
        : nextGoal === 'gain'
          ? String(absRate || 0.25)
          : String(-(absRate || 0.5));
    setSetupForm({ ...setupForm, goal: nextGoal, weeklyRate: nextRate });
  };

  return (
    <div className="max-w-md mx-auto my-12 bg-slate-800/90 p-6 sm:p-8 rounded-2xl shadow-xl border border-slate-700">
      <h1 className="text-2xl font-bold mb-2 text-indigo-400">Configuração Inicial</h1>
      <p className="text-slate-400 text-sm mb-6">
        Insira seus dados para calibrar o ponto de partida ideal da sua taxa de gasto energético (TDEE base).
      </p>
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label htmlFor="onb-age" className="block text-xs uppercase text-slate-400 mb-1">
            Idade (anos)
          </label>
          <input
            id="onb-age"
            required
            type="number"
            min="12"
            max="110"
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white"
            value={setupForm.age}
            onChange={(e) => setSetupForm({ ...setupForm, age: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="onb-height" className="block text-xs uppercase text-slate-400 mb-1">
            Altura (cm)
          </label>
          <input
            id="onb-height"
            required
            type="number"
            min="100"
            max="250"
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white"
            value={setupForm.height}
            onChange={(e) => setSetupForm({ ...setupForm, height: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="onb-weight" className="block text-xs uppercase text-slate-400 mb-1">
            Peso Atual (kg)
          </label>
          <input
            id="onb-weight"
            required
            type="number"
            step="0.1"
            min="25"
            max="350"
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white"
            value={setupForm.weight}
            onChange={(e) => setSetupForm({ ...setupForm, weight: e.target.value })}
          />
        </div>
        <div>
          <label htmlFor="onb-gender" className="block text-xs uppercase text-slate-400 mb-1">
            Sexo Biológico
          </label>
          <select
            id="onb-gender"
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white"
            value={setupForm.gender}
            onChange={(e) => setSetupForm({ ...setupForm, gender: e.target.value })}
          >
            <option value="M">Masculino</option>
            <option value="F">Feminino</option>
          </select>
        </div>
        <div>
          <label htmlFor="onb-activity" className="block text-xs uppercase text-slate-400 mb-1">
            Atividade Fora dos Treinos (NEAT)
          </label>
          <select
            id="onb-activity"
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white"
            value={setupForm.activityLevel}
            onChange={(e) => setSetupForm({ ...setupForm, activityLevel: e.target.value })}
          >
            <option value="1.2">Sedentário (trabalho sentado, &lt;5k passos/dia)</option>
            <option value="1.375">Levemente Ativo (rotina mista, 5k–8k passos/dia)</option>
            <option value="1.55">Moderadamente Ativo (em pé/caminhando, 8k–12k passos/dia)</option>
            <option value="1.725">Altamente Ativo (trabalho físico intenso, &gt;12k passos/dia)</option>
          </select>
          <p className="text-[11px] text-slate-400 mt-1">
            Se você registra o gasto dos treinos diariamente (bônus de 65% eat-back), escolha aqui apenas sua rotina fora do treino para evitar dupla contagem.
          </p>
        </div>
        <div>
          <label htmlFor="onb-goal" className="block text-xs uppercase text-slate-400 mb-1">
            Objetivo Primário
          </label>
          <select
            id="onb-goal"
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white"
            value={setupForm.goal}
            onChange={(e) => handleGoalChange(e.target.value)}
          >
            <option value="loss">Definição / Perda de Peso (Déficit)</option>
            <option value="maintenance">Manutenção Metabólica (Homeostase)</option>
            <option value="gain">Hipertrofia / Ganho de Massa (Superávit)</option>
          </select>
        </div>
        <div>
          <label htmlFor="onb-rate" className="block text-xs uppercase text-slate-400 mb-1">
            Ritmo Semanal Esperado (kg/semana)
          </label>
          <input
            id="onb-rate"
            required
            type="number"
            step="0.05"
            min={setupForm.goal === 'gain' ? '0.05' : setupForm.goal === 'maintenance' ? '0' : '-1.5'}
            max={setupForm.goal === 'loss' ? '-0.05' : setupForm.goal === 'maintenance' ? '0' : '1.0'}
            disabled={setupForm.goal === 'maintenance'}
            className="w-full bg-slate-900 border border-slate-700 rounded-lg p-2.5 text-white disabled:opacity-50"
            value={setupForm.weeklyRate}
            onChange={(e) => setSetupForm({ ...setupForm, weeklyRate: e.target.value })}
          />
        </div>
        <button
          type="submit"
          className="w-full bg-indigo-600 hover:bg-indigo-700 font-semibold p-3 rounded-lg transition-colors mt-2"
        >
          Calcular Meu Ponto de Partida
        </button>
      </form>
    </div>
  );
}
