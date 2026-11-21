'use client';

import { History, X, Sparkles } from 'lucide-react';
import { formatDateBR } from '@/lib/chartUtils';

interface CatchUpBannerProps {
  missingDates: string[];
  onOpenBatch: () => void;
  onDismiss: () => void;
}

export default function CatchUpBanner({
  missingDates,
  onOpenBatch,
  onDismiss,
}: CatchUpBannerProps) {
  if (missingDates.length === 0) return null;

  const latestMissing = missingDates[0];
  const oldestMissing = missingDates[missingDates.length - 1];

  return (
    <div className="glass-card border-amber-500/30 bg-gradient-to-r from-amber-500/10 via-slate-900/90 to-indigo-500/10 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in-up">
      <div className="flex items-start sm:items-center gap-3">
        <div className="p-2 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-300 shrink-0">
          <History className="h-4 w-4" />
        </div>
        <div>
          <p className="text-sm font-semibold text-slate-100">
            {missingDates.length === 1
              ? `1 dia recente sem registro nutricional (${formatDateBR(latestMissing)})`
              : `${missingDates.length} dias recentes sem registro nutricional (${formatDateBR(oldestMissing)} a ${formatDateBR(latestMissing)})`}
          </p>
          <p className="text-xs text-slate-400">
            Preencha em segundos com a escala rápida ou recordatório IA para manter seu TDEE fiel e evitar viés de omissão.
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
        <button
          type="button"
          onClick={onOpenBatch}
          className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-200 text-xs font-bold transition flex items-center gap-1.5"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Preencher agora
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="p-2 rounded-xl text-slate-500 hover:text-slate-300 hover:bg-slate-800/60 transition"
          title="Agora não"
          aria-label="Dispensar lembrete"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
