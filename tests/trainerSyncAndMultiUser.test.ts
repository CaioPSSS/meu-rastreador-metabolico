import crypto from 'crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createSessionToken, parseSessionToken } from '@/lib/auth';
import { getExerciseCalorieSummary } from '@/lib/metabolicAlgo';
import { resolveTrainerTargetUser } from '@/lib/serverAuth';
import { syncTrainerDailyActivity, type TrainerSyncStore, type TrainerSyncTxStore } from '@/lib/trainerSyncService';
import { splitSqlStatements } from '../scripts/prepush-safe-migration.mjs';

function createMemoryTrainerStore(): {
  store: TrainerSyncStore;
  dailyLogs: Map<string, Record<string, unknown>>;
  workoutSessions: Map<string, Array<Record<string, unknown>>>;
} {
  const dailyLogs = new Map<string, Record<string, unknown>>();
  const workoutSessions = new Map<string, Array<Record<string, unknown>>>();

  const txStore: TrainerSyncTxStore = {
    workoutSession: {
      async deleteMany({ where }) {
        const key = `${where.userId}:${where.date}`;
        const existing = workoutSessions.get(key) ?? [];
        const remaining = where.source
          ? existing.filter((s) => s.source !== where.source)
          : [];
        workoutSessions.set(key, remaining);
        return { count: existing.length - remaining.length };
      },
      async create({ data }) {
        const key = `${data.userId}:${data.date}`;
        const existing = workoutSessions.get(key) ?? [];
        const row = { ...data, id: `ws_${existing.length + 1}` };
        workoutSessions.set(key, [...existing, row]);
        return row;
      },
    },
    dailyLog: {
      async upsert({ where, update, create }) {
        const key = `${where.userId_date.userId}:${where.userId_date.date}`;
        const existing = dailyLogs.get(key);
        const next = existing ? { ...existing, ...update } : { ...create };
        dailyLogs.set(key, next);
        return next;
      },
    },
  };

  const store: TrainerSyncStore = {
    async $transaction(fn) {
      return fn(txStore);
    },
    dailyLog: {
      async findUnique({ where }) {
        const key = `${where.userId_date.userId}:${where.userId_date.date}`;
        const row = dailyLogs.get(key);
        if (!row) return null;
        return {
          date: row.date as string,
          caloriesConsumed: (row.caloriesConsumed as number | null) ?? null,
          proteinConsumed: (row.proteinConsumed as number | null) ?? null,
          carbsConsumed: (row.carbsConsumed as number | null) ?? null,
          fatConsumed: (row.fatConsumed as number | null) ?? null,
          weight: (row.weight as number | null) ?? null,
          sleepHours: (row.sleepHours as number | null) ?? null,
          stressLevel: (row.stressLevel as number | null) ?? null,
          trainingType: (row.trainingType as string) ?? 'Descanso',
          caloriesBurned: (row.caloriesBurned as number | null) ?? null,
          grossCaloriesBurned: (row.grossCaloriesBurned as number | null) ?? null,
          netCaloriesBurned: (row.netCaloriesBurned as number | null) ?? null,
          bmrDeductedCalories: (row.bmrDeductedCalories as number | null) ?? null,
          loggingMode: (row.loggingMode as string) ?? 'tracked',
          adherenceTier: (row.adherenceTier as string | null) ?? null,
          proteinTier: (row.proteinTier as string | null) ?? null,
        };
      },
    },
    userSettings: {
      async findUnique({ where }) {
        return {
          currentCalorieTarget: where.userId === 'user_owner' ? 2400 : 1800,
          goal: 'loss',
        };
      },
    },
  };

  return { store, dailyLogs, workoutSessions };
}

describe('Trainer Sync v2 & Multi-User Isolation (Regressão Bugs A/B + Multi-Usuário)', () => {
  it('Cenário 1 (Bug A): armazena treino único 1:1 sem multiplicador oculto de 1.30x', async () => {
    const { store, dailyLogs } = createMemoryTrainerStore();
    const res = await syncTrainerDailyActivity({
      userId: 'user_owner',
      headerSchemaVersion: '2',
      body: {
        schemaVersion: 2,
        syncMode: 'replace_daily_total',
        date: '2026-11-23',
        trainingType: 'Musculação',
        caloriesBurned: 390,
        grossCaloriesBurned: 390,
        netCaloriesBurned: 315,
        bmrDeductedCalories: 75,
        durationMinutes: 60,
      },
      store,
      syncMealsForDay: async () => ({}),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const saved = dailyLogs.get('user_owner:2026-11-23');
    expect(saved?.caloriesBurned).toBe(390);
    expect(saved?.grossCaloriesBurned).toBe(390);
    expect(saved?.netCaloriesBurned).toBe(315);

    const summary = getExerciseCalorieSummary({
      caloriesBurned: saved?.caloriesBurned as number,
      grossCaloriesBurned: saved?.grossCaloriesBurned as number,
      netCaloriesBurned: saved?.netCaloriesBurned as number,
    });
    expect(summary.grossCalories).toBe(390);
    expect(summary.dietCredit).toBe(315);
    expect(summary.isNetCalibrated).toBe(true);
  });

  it('Cenário 2 e 3 (Bug B + Re-sync 3x): substitui 1º treino pelo consolidado Híbrido 588/492 sem empilhar nem somar em re-sync', async () => {
    const { store, dailyLogs, workoutSessions } = createMemoryTrainerStore();

    // 1º treino do dia
    await syncTrainerDailyActivity({
      userId: 'user_owner',
      headerSchemaVersion: '2',
      body: {
        schemaVersion: 2,
        syncMode: 'replace_daily_total',
        date: '2026-11-28',
        trainingType: 'Musculação',
        workoutTitle: 'Musculação',
        caloriesBurned: 403,
        grossCaloriesBurned: 403,
        netCaloriesBurned: 335,
      },
      store,
      syncMealsForDay: async () => ({}),
    });

    // 2º treino consolidado enviado pelo Personal Trainer + 2 re-syncs repetidos
    const hybridPayload = {
      schemaVersion: 2,
      syncMode: 'replace_daily_total',
      sourceApp: 'Personal-Trainer',
      date: '2026-11-28',
      trainingType: 'Híbrido',
      workoutTitle: 'Musculação + Corrida 5.0 km',
      caloriesBurned: 588,
      grossCaloriesBurned: 588,
      netCaloriesBurned: 492,
      bmrDeductedCalories: 96,
      durationMinutes: 95,
      activities: [
        {
          id: 'act_1',
          kind: 'strength',
          title: 'Musculação',
          durationMinutes: 55,
          grossCaloriesBurned: 310,
          netCaloriesBurned: 250,
        },
        {
          id: 'act_2',
          kind: 'run',
          title: 'Corrida 5.0 km',
          durationMinutes: 40,
          grossCaloriesBurned: 278,
          netCaloriesBurned: 242,
        },
      ],
    };

    for (let i = 0; i < 3; i++) {
      const r = await syncTrainerDailyActivity({
        userId: 'user_owner',
        headerSchemaVersion: '2',
        body: hybridPayload,
        store,
        syncMealsForDay: async () => ({}),
      });
      expect(r.ok).toBe(true);
    }

    const saved = dailyLogs.get('user_owner:2026-11-28');
    // NUNCA 403+588=991 nem 403+588+588=1579
    expect(saved?.caloriesBurned).toBe(588);
    expect(saved?.grossCaloriesBurned).toBe(588);
    expect(saved?.netCaloriesBurned).toBe(492);
    expect(saved?.bmrDeductedCalories).toBe(96);
    expect(saved?.trainingType).toBe('Híbrido');

    // WorkoutSession também nunca empilha: apenas as 2 atividades do snapshot atual
    const sessions = workoutSessions.get('user_owner:2026-11-28') ?? [];
    expect(sessions).toHaveLength(2);

    const summary = getExerciseCalorieSummary({
      caloriesBurned: saved?.caloriesBurned as number,
      grossCaloriesBurned: saved?.grossCaloriesBurned as number,
      netCaloriesBurned: saved?.netCaloriesBurned as number,
      bmrDeductedCalories: saved?.bmrDeductedCalories as number,
    });
    // Crédito na dieta = 492 (NUNCA 1026!)
    expect(summary.dietCredit).toBe(492);
  });

  it('Cenário 4: limpa dia com caloriesBurned=0 / Descanso mantendo peso/sono locais', async () => {
    const { store, dailyLogs, workoutSessions } = createMemoryTrainerStore();

    await syncTrainerDailyActivity({
      userId: 'user_owner',
      headerSchemaVersion: '2',
      body: {
        schemaVersion: 2,
        date: '2026-11-27',
        trainingType: 'Corrida',
        caloriesBurned: 450,
        grossCaloriesBurned: 450,
        netCaloriesBurned: 380,
        bodyWeightKg: 78.2,
        sleepHours: 7.5,
      },
      store,
      syncMealsForDay: async () => ({}),
    });

    // Reconciliação apaga o treino antigo enviando 0 kcal / Descanso e nulls biométricos
    const res = await syncTrainerDailyActivity({
      userId: 'user_owner',
      headerSchemaVersion: '2',
      body: {
        schemaVersion: 2,
        syncMode: 'replace_daily_total',
        date: '2026-11-27',
        trainingType: 'Descanso',
        caloriesBurned: 0,
        grossCaloriesBurned: 0,
        netCaloriesBurned: 0,
        bodyWeightKg: null,
        sleepHours: null,
      },
      store,
      syncMealsForDay: async () => ({}),
    });

    expect(res.ok).toBe(true);
    const saved = dailyLogs.get('user_owner:2026-11-27');
    expect(saved?.caloriesBurned).toBe(0);
    expect(saved?.grossCaloriesBurned).toBe(0);
    expect(saved?.netCaloriesBurned).toBe(0);
    expect(saved?.trainingType).toBe('Descanso');
    expect(workoutSessions.get('user_owner:2026-11-27')).toHaveLength(0);
    // Pesagens/sono prévios foram preservados mesmo com null no reconcile
    expect(saved?.weight).toBe(78.2);
    expect(saved?.sleepHours).toBe(7.5);
  });

  it('Cenário 5: resolve usuários por e-mail com isolamento completo, retorna 404 para desconhecido e invalida cookies legados', async () => {
    const owner = {
      id: 'user_owner',
      email: 'owner@exemplo.com',
      name: 'Owner',
      role: 'owner' as const,
      isActive: true,
      passwordHash: 'scrypt$salt$hash',
    };
    const member = {
      id: 'user_member_2',
      email: 'usuario2@email.com',
      name: 'Usuario 2',
      role: 'member' as const,
      isActive: true,
      passwordHash: 'scrypt$salt$hash',
    };

    const fakeDb = {
      appUser: {
        async findUnique({ where }: { where: { email: string } }) {
          if (where.email === owner.email) return owner;
          if (where.email === member.email) return member;
          return null;
        },
        async findFirst() {
          return owner;
        },
      },
    };

    // 1. x-user-email do 2º usuário roteia apenas para user_member_2
    const resolvedMember = await resolveTrainerTargetUser(
      { headers: new Headers({ 'x-user-email': '  Usuario2@Email.COM  ' }) },
      null,
      fakeDb,
    );
    expect(resolvedMember.ok).toBe(true);
    if (resolvedMember.ok) {
      expect(resolvedMember.user.id).toBe('user_member_2');
    }

    // 2. E-mail desconhecido DEVE retornar 404 USER_NOT_FOUND e NUNCA cair no owner
    const missing = await resolveTrainerTargetUser(
      { headers: new Headers({ 'x-user-email': 'desconhecido@email.com' }) },
      null,
      fakeDb,
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.status).toBe(404);
      expect(missing.body.error).toBe('USER_NOT_FOUND');
    }

    // 3. Apenas chamada legada sem x-user-email/userEmail cai no owner
    const legacy = await resolveTrainerTargetUser({ headers: new Headers() }, null, fakeDb);
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.user.id).toBe('user_owner');
    }

    // 4. Isolamento de storage entre Owner e Usuário 2 + rejeição de cookie legado sem userId
    const { store, dailyLogs } = createMemoryTrainerStore();
    await syncTrainerDailyActivity({
      userId: owner.id,
      body: { date: '2026-11-28', trainingType: 'Musculação', caloriesBurned: 390 },
      store,
      syncMealsForDay: async () => ({}),
    });
    await syncTrainerDailyActivity({
      userId: member.id,
      body: { date: '2026-11-28', trainingType: 'Corrida', caloriesBurned: 610 },
      store,
      syncMealsForDay: async () => ({}),
    });

    expect(dailyLogs.get('user_owner:2026-11-28')?.caloriesBurned).toBe(390);
    expect(dailyLogs.get('user_member_2:2026-11-28')?.caloriesBurned).toBe(610);

    process.env.APP_PASSWORD = 'test-app-password';
    delete process.env.SESSION_SECRET;
    delete process.env.AUTH_SECRET;
    const secret = crypto
      .createHmac('sha256', 'metabolic-tracker:session-signing-v1')
      .update('test-app-password')
      .digest('hex');

    const legacyPayload = Buffer.from(
      JSON.stringify({ role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 }),
    ).toString('base64url');
    const legacySig = crypto.createHmac('sha256', secret).update(legacyPayload).digest('base64url');
    expect(parseSessionToken(`${legacyPayload}.${legacySig}`)).toBeNull();

    const validToken = createSessionToken({ id: member.id, email: member.email, role: 'member' });
    expect(parseSessionToken(validToken)?.userId).toBe('user_member_2');
  });

  it('divide migration.sql em comandos individuais válidos para prepared statements (sem erro 42601)', () => {
    const migrationPath = path.resolve(
      process.cwd(),
      'prisma/migrations/20261128000000_multiuser_sync_v2/migration.sql',
    );
    const sql = fs.readFileSync(migrationPath, 'utf8');
    const statements: string[] = splitSqlStatements(sql);

    // Deve produzir múltiplos comandos top-level (DO $$, CREATE TABLE, CREATE INDEX, ALTER TABLE..., DO $$)
    expect(statements.length).toBeGreaterThanOrEqual(20);
    // O primeiro bloco DO $$ deve estar intacto (começa com DO $$ e termina com END $$)
    expect(statements[0]).toContain('CREATE TYPE "UserRole"');
    expect(statements[0]).toMatch(/END\s+\$\$$/);
    // O último bloco DO $$ com backfill e deduplicação também deve permanecer unido
    const lastStmt = statements[statements.length - 1];
    expect(lastStmt).toContain('owner_bootstrap');
    expect(lastStmt).toMatch(/END\s+\$\$$/);

    // Nenhum comando não-DO deve conter ';' residual fora de aspas/comentários
    for (const stmt of statements) {
      const trimmed = stmt.replace(/^(\s*--[^\n]*\n)+/, '').trim();
      expect(trimmed.length).toBeGreaterThan(0);
      if (!trimmed.startsWith('DO ')) {
        const withoutComments = trimmed.replace(/--[^\n]*/g, '').replace(/'[^']*'/g, '');
        expect(withoutComments).not.toContain(';');
      }
    }
  });
});
