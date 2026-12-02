'use client';

import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, ArrowRight, ShieldCheck, AlertCircle, UserPlus, Mail } from 'lucide-react';

export default function LoginPage() {
  const router = useRouter();
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [needsInitialSetup, setNeedsInitialSetup] = useState(false);

  // Campos comuns / login
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  // Campos exclusivos de setup inicial (Owner)
  const [name, setName] = useState('');
  const [serverPassword, setServerPassword] = useState('');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const checkAuthStatus = async () => {
      try {
        const res = await fetch('/api/auth/status', { cache: 'no-store' });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) {
          setNeedsInitialSetup(Boolean(data.needsInitialSetup));
        }
      } catch {
        // Fallback silencioso para modo login padrão
      } finally {
        if (!cancelled) {
          setCheckingStatus(false);
        }
      }
    };
    void checkAuthStatus();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLoginSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!email.trim() || !password.trim()) return;

    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const data = await res.json();
      if (res.status === 409 && data.needsInitialSetup) {
        setNeedsInitialSetup(true);
        setError(null);
        return;
      }

      if (!res.ok) {
        setError(data.error || 'E-mail ou senha inválidos.');
        return;
      }

      router.replace('/');
      router.refresh();
    } catch {
      setError('Falha de conexão com o servidor.');
    } finally {
      setLoading(false);
    }
  };

  const handleSetupOwnerSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!name.trim() || !email.trim() || !password.trim() || !serverPassword.trim()) return;

    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/auth/setup-owner', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password, serverPassword }),
      });

      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Falha ao configurar a conta principal.');
        return;
      }

      router.replace('/');
      router.refresh();
    } catch {
      setError('Falha de conexão com o servidor.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md glass-card p-6 sm:p-8 space-y-6 shadow-2xl border border-slate-800/80 animate-fade-in-up">
        <div className="flex flex-col items-center text-center space-y-2">
          <div className="p-3.5 rounded-2xl bg-gradient-to-br from-emerald-500/20 to-indigo-500/20 border border-emerald-500/30 text-emerald-400 shadow-lg">
            {needsInitialSetup ? <UserPlus className="h-7 w-7" /> : <Lock className="h-7 w-7" />}
          </div>
          <h1 className="text-2xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-indigo-400 via-emerald-400 to-cyan-400">
            Metabolic Tracker
          </h1>
          <p className="text-xs text-slate-400 max-w-sm">
            {checkingStatus
              ? 'Verificando estado do servidor...'
              : needsInitialSetup
              ? 'Primeiro acesso multi-usuário: crie sua conta principal (Owner). Todos os dados já existentes serão migrados automaticamente para ela.'
              : 'Entre com seu e-mail e senha para acessar seu painel metabólico isolado.'}
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {checkingStatus ? (
          <div className="py-8 text-center text-xs text-slate-500">Carregando autenticação...</div>
        ) : needsInitialSetup ? (
          <form onSubmit={handleSetupOwnerSubmit} className="space-y-4">
            <div className="p-3 rounded-xl bg-indigo-500/10 border border-indigo-500/25 text-indigo-200 text-xs leading-relaxed">
              Use <strong>exatamente o mesmo e-mail</strong> cadastrado no Personal Trainer para parear seus treinos automaticamente.
            </div>

            <div>
              <label
                htmlFor="owner-name"
                className="block text-xs uppercase text-slate-400 font-semibold tracking-wider mb-1.5"
              >
                Seu Nome
              </label>
              <input
                id="owner-name"
                type="text"
                required
                autoFocus
                placeholder="Ex: Caio Souza"
                className="w-full bg-[#080d1a] border border-slate-700/80 rounded-xl px-4 py-3 text-white placeholder-slate-600 text-sm transition focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="owner-email"
                className="block text-xs uppercase text-slate-400 font-semibold tracking-wider mb-1.5"
              >
                E-mail (mesmo do Personal Trainer)
              </label>
              <div className="relative">
                <Mail className="h-4 w-4 text-slate-500 absolute left-3.5 top-3.5" />
                <input
                  id="owner-email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="seu@email.com"
                  className="w-full bg-[#080d1a] border border-slate-700/80 rounded-xl pl-10 pr-4 py-3 text-white placeholder-slate-600 text-sm transition focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="owner-password"
                className="block text-xs uppercase text-slate-400 font-semibold tracking-wider mb-1.5"
              >
                Nova Senha Pessoal
              </label>
              <input
                id="owner-password"
                type="password"
                required
                minLength={6}
                autoComplete="new-password"
                placeholder="Mínimo 6 caracteres"
                className="w-full bg-[#080d1a] border border-slate-700/80 rounded-xl px-4 py-3 text-white placeholder-slate-600 text-sm transition focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <div>
              <label
                htmlFor="server-password"
                className="block text-xs uppercase text-slate-400 font-semibold tracking-wider mb-1.5"
              >
                Senha Atual do Servidor (APP_PASSWORD)
              </label>
              <input
                id="server-password"
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
                className="w-full bg-[#080d1a] border border-slate-700/80 rounded-xl px-4 py-3 text-white placeholder-slate-600 text-sm transition focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
                value={serverPassword}
                onChange={(e) => setServerPassword(e.target.value)}
              />
            </div>

            <button
              type="submit"
              disabled={loading || !name.trim() || !email.trim() || !password.trim() || !serverPassword.trim()}
              className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-sm transition shadow-lg hover:shadow-emerald-500/20 flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <span>{loading ? 'Migrando dados e criando conta...' : 'Criar Conta Principal e Migrar Dados'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleLoginSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="access-email"
                className="block text-xs uppercase text-slate-400 font-semibold tracking-wider mb-1.5"
              >
                E-mail
              </label>
              <div className="relative">
                <Mail className="h-4 w-4 text-slate-500 absolute left-3.5 top-3.5" />
                <input
                  id="access-email"
                  type="email"
                  required
                  autoFocus
                  autoComplete="email"
                  placeholder="seu@email.com"
                  className="w-full bg-[#080d1a] border border-slate-700/80 rounded-xl pl-10 pr-4 py-3 text-white placeholder-slate-600 text-sm transition focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="access-password"
                className="block text-xs uppercase text-slate-400 font-semibold tracking-wider mb-1.5"
              >
                Senha
              </label>
              <input
                id="access-password"
                type="password"
                required
                autoComplete="current-password"
                placeholder="••••••••"
                className="w-full bg-[#080d1a] border border-slate-700/80 rounded-xl px-4 py-3 text-white placeholder-slate-600 text-sm transition focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500/30"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            <button
              type="submit"
              disabled={loading || !email.trim() || !password.trim()}
              className="w-full py-3 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold rounded-xl text-sm transition shadow-lg hover:shadow-emerald-500/20 flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <span>{loading ? 'Verificando...' : 'Acessar Painel'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        )}

        <div className="pt-2 border-t border-slate-800/70 flex items-center justify-center gap-1.5 text-[11px] text-slate-500">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400/80" />
          <span>Sessão criptografada ativa por 30 dias neste dispositivo</span>
        </div>
      </div>
    </main>
  );
}
