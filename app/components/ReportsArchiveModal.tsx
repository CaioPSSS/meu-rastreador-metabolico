'use client';

import { useEffect, useState } from 'react';
import { X, Brain, Calendar, CheckCircle2, Loader2, Sparkles } from 'lucide-react';
import ModalPortal from './ModalPortal';
import AiReportViewer from './AiReportViewer';

export interface ArchivedReportItem {
  id: string;
  createdAt: string;
  content: string;
  isRead: boolean;
  recalibration?: {
    applied?: boolean;
    delta?: number;
    newTarget?: number;
    previousTarget?: number;
    reasoning?: string;
  } | null;
}

interface ReportsArchiveModalProps {
  isOpen: boolean;
  onClose: () => void;
  onReportRead?: (reportId: string) => void;
}

export default function ReportsArchiveModal({
  isOpen,
  onClose,
  onReportRead,
}: ReportsArchiveModalProps) {
  const [reports, setReports] = useState<ArchivedReportItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    const fetchReports = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch('/api/reports?limit=30');
        if (!res.ok) throw new Error('Falha ao carregar relatórios.');
        const data = await res.json();
        if (active && Array.isArray(data.reports)) {
          setReports(data.reports);
          if (data.reports.length > 0) {
            setSelectedId((prev) => prev ?? data.reports[0].id);
          }
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Erro ao carregar histórico de relatórios.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void fetchReports();
    return () => {
      active = false;
    };
  }, [isOpen]);

  const activeReport = reports.find((r) => r.id === selectedId) ?? reports[0] ?? null;

  const handleMarkAsRead = async (reportId: string) => {
    try {
      const res = await fetch(`/api/reports/${reportId}/read`, { method: 'POST' });
      if (res.ok) {
        setReports((prev) =>
          prev.map((r) => (r.id === reportId ? { ...r, isRead: true } : r)),
        );
        onReportRead?.(reportId);
      }
    } catch (err) {
      console.error('Erro ao marcar relatório como lido:', err);
    }
  };

  if (!isOpen) return null;

  return (
    <ModalPortal isOpen={isOpen} onClose={onClose} ariaLabel="Arquivo de Relatórios Semanais da IA">
      <div
        className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center bg-slate-950/85 px-4 py-6 backdrop-blur-sm"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-4xl rounded-3xl border border-slate-700/80 bg-slate-900 p-5 sm:p-6 shadow-2xl my-auto space-y-5 max-h-[90vh] flex flex-col">
          {/* Header */}
          <div className="flex items-start justify-between gap-3 shrink-0">
            <div>
              <span className="text-xs uppercase tracking-widest font-semibold text-indigo-400">
                Consultoria Metabólica Semanal
              </span>
              <h2 className="mt-0.5 text-lg font-bold text-white flex items-center gap-2">
                <Brain className="h-5 w-5 text-indigo-400" />
                Arquivo de Relatórios IA ({reports.length})
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar arquivo de relatórios"
              className="p-2 rounded-xl bg-slate-800/70 border border-slate-700 text-slate-400 hover:text-white transition"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {loading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs">
              <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
              <span>Carregando relatórios semanais...</span>
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
              {error}
            </div>
          ) : reports.length === 0 ? (
            <div className="py-10 text-center space-y-2 bg-slate-950/50 rounded-2xl border border-slate-800">
              <Sparkles className="h-8 w-8 text-indigo-400 mx-auto" />
              <p className="text-sm font-semibold text-slate-200">Nenhum relatório semanal gerado ainda</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                Os relatórios são gerados automaticamente toda segunda-feira pelo cron semanal assim que houver dados registrados.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-4 min-h-0 flex-1 overflow-hidden">
              {/* Lista lateral de relatórios */}
              <div className="md:col-span-4 space-y-1.5 overflow-y-auto pr-1 max-h-48 md:max-h-[60vh]">
                {reports.map((report) => {
                  const isSelected = activeReport?.id === report.id;
                  return (
                    <button
                      key={report.id}
                      type="button"
                      onClick={() => setSelectedId(report.id)}
                      className={`w-full text-left p-3 rounded-xl border transition space-y-1 ${
                        isSelected
                          ? 'bg-indigo-500/15 border-indigo-400/60 text-white'
                          : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold flex items-center gap-1.5">
                          <Calendar className="h-3.5 w-3.5 text-indigo-400" />
                          {new Date(report.createdAt).toLocaleDateString('pt-BR', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </span>
                        {!report.isRead && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-rose-500/20 text-rose-300 font-semibold">
                            Novo
                          </span>
                        )}
                      </div>
                      {report.recalibration?.applied && (
                        <span className="text-[11px] text-emerald-300 block">
                          Meta: {report.recalibration.previousTarget} → {report.recalibration.newTarget} kcal
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* Conteúdo do relatório selecionado */}
              {activeReport && (
                <div className="md:col-span-8 overflow-y-auto pr-1 max-h-[60vh] space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap pb-2 border-b border-slate-800">
                    <span className="text-xs text-slate-400">
                      Emitido em{' '}
                      {new Date(activeReport.createdAt).toLocaleString('pt-BR', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </span>
                    {!activeReport.isRead && (
                      <button
                        type="button"
                        onClick={() => handleMarkAsRead(activeReport.id)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Marcar como lido
                      </button>
                    )}
                  </div>
                  <AiReportViewer content={activeReport.content} />
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </ModalPortal>
  );
}
