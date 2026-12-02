import { Prisma } from '@prisma/client';
import { isEstimatedLoggingMode, normalizeLoggingMode } from './retrospectiveConfig';

export interface ActivityItemV2 {
  id?: string;
  kind?: string;
  title?: string | null;
  durationMinutes?: number | null;
  grossCaloriesBurned?: number | null;
  netCaloriesBurned?: number | null;
  caloriesSource?: string | null;
}

export interface ActivitySyncPayload {
  schemaVersion?: number;
  syncMode?: string;
  sourceApp?: string;
  userEmail?: string | null;
  athleteProfileId?: string | null;
  date: string;
  caloriesBurned?: number | null;
  grossCaloriesBurned?: number | null;
  netCaloriesBurned?: number | null;
  bmrDeductedCalories?: number | null;
  trainingType?: string | null;
  workoutTitle?: string | null;
  durationMinutes?: number | null;
  durationMin?: number | null;
  sessionRpe?: number | null;
  sleepHours?: number | null;
  bodyWeightKg?: number | null;
  stressLevel?: number | null;
  activities?: ActivityItemV2[] | null;
}

export interface DailyNutritionData {
  date: string;
  caloriesConsumed: number | null;
  proteinConsumed: number | null;
  carbsConsumed: number | null;
  fatConsumed: number | null;
  currentCalorieTarget: number | null;
  dietGoal: string | null;
  weight: number | null;
  sleepHours: number | null;
  stressLevel: number | null;
  trainingType: string | null;
  caloriesBurned: number | null;
  grossCaloriesBurned: number | null;
  netCaloriesBurned: number | null;
  bmrDeductedCalories: number | null;
  loggingMode: string;
  adherenceTier: string | null;
  proteinTier: string | null;
  isEstimated: boolean;
}

export interface TrainerSyncTxStore {
  workoutSession: {
    deleteMany(args: {
      where: { userId: string; date: string; source?: string };
    }): Promise<unknown>;
    create(args: {
      data: Prisma.WorkoutSessionUncheckedCreateInput;
    }): Promise<unknown>;
  };
  dailyLog: {
    upsert(args: {
      where: { userId_date: { userId: string; date: string } };
      update: Prisma.DailyLogUncheckedUpdateInput;
      create: Prisma.DailyLogUncheckedCreateInput;
    }): Promise<unknown>;
  };
}

export interface TrainerSyncStore {
  $transaction<T>(fn: (tx: TrainerSyncTxStore) => Promise<T>): Promise<T>;
  dailyLog: {
    findUnique(args: {
      where: { userId_date: { userId: string; date: string } };
    }): Promise<{
      date: string;
      caloriesConsumed: number | null;
      proteinConsumed: number | null;
      carbsConsumed: number | null;
      fatConsumed: number | null;
      weight: number | null;
      sleepHours: number | null;
      stressLevel: number | null;
      trainingType: string;
      caloriesBurned: number | null;
      grossCaloriesBurned: number | null;
      netCaloriesBurned: number | null;
      bmrDeductedCalories: number | null;
      loggingMode: string;
      adherenceTier: string | null;
      proteinTier: string | null;
    } | null>;
  };
  userSettings: {
    findUnique(args: {
      where: { userId: string };
    }): Promise<{ currentCalorieTarget: number; goal: string } | null>;
  };
}

export type SyncDailyActivityResult =
  | {
      ok: true;
      status: 200;
      body: {
        success: true;
        schemaVersion: number;
        syncMode: 'replace_daily_total';
        date: string;
        sessionsCount: number;
        nutrition: DailyNutritionData;
      };
    }
  | {
      ok: false;
      status: 400;
      body: { error: string };
    };

function toOptionalFiniteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function normalizeTrainingType(rawType: string | null | undefined): string {
  if (!rawType || !rawType.trim()) return 'Descanso';
  const trimmed = rawType.trim();
  if (trimmed === 'Cross-Training') return 'Híbrido';
  return trimmed;
}

function mapActivityKindToTrainingType(kind: string | undefined, fallbackType: string): string {
  if (!kind) return fallbackType;
  const normalized = kind.trim().toLowerCase();
  if (normalized === 'strength' || normalized === 'musculacao' || normalized === 'musculação') {
    return 'Musculação';
  }
  if (normalized === 'run' || normalized === 'running' || normalized === 'corrida' || normalized === 'cardio') {
    return 'Corrida';
  }
  if (normalized === 'hybrid' || normalized === 'hibrido' || normalized === 'híbrido' || normalized === 'crossfit') {
    return 'Híbrido';
  }
  return fallbackType;
}

/**
 * Processa o payload de atividade do Personal Trainer (Contrato v1/v2) de forma
 * estritamente idempotente por (userId, date) — modo replace_daily_total.
 *
 * Correção forense dos Bugs A e B:
 * 1. NUNCA aplica multiplicador (1.30x) em cima das calorias recebidas (armazenamento 1:1).
 * 2. NUNCA empilha WorkoutSession anteriores da origem `trainer_webhook` na mesma data:
 *    remove todas as sessões anteriores de `trainer_webhook` em (userId, date) e grava
 *    exatamente o snapshot consolidado atual (ou 0 sessões quando Descanso / 0 kcal).
 * 3. Armazena grossCaloriesBurned e netCaloriesBurned transparentemente para a dieta.
 */
export async function syncTrainerDailyActivity(params: {
  userId: string;
  body: ActivitySyncPayload;
  headerSchemaVersion?: string | null;
  headerSourceApp?: string | null;
  store: TrainerSyncStore;
  syncMealsForDay: (userId: string, date: string) => Promise<unknown>;
}): Promise<SyncDailyActivityResult> {
  const { userId, body, headerSchemaVersion, headerSourceApp, store, syncMealsForDay } = params;

  const date = typeof body.date === 'string' ? body.date.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return {
      ok: false,
      status: 400,
      body: { error: 'Campo date é obrigatório no formato YYYY-MM-DD.' },
    };
  }

  const schemaVersion =
    Number(body.schemaVersion ?? headerSchemaVersion ?? 1) >= 2 ? 2 : 1;
  const sourceApp =
    (typeof body.sourceApp === 'string' && body.sourceApp.trim()) ||
    (headerSourceApp && headerSourceApp.trim()) ||
    'Personal-Trainer';

  // Prioriza grossCaloriesBurned (v2) com fallback para caloriesBurned; aceita 0 explicitamente.
  const rawCaloriesInput =
    body.grossCaloriesBurned !== undefined && body.grossCaloriesBurned !== null
      ? body.grossCaloriesBurned
      : body.caloriesBurned;

  let grossCalories: number | null = null;
  if (rawCaloriesInput !== undefined && rawCaloriesInput !== null) {
    const parsed = Number(rawCaloriesInput);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return {
        ok: false,
        status: 400,
        body: { error: 'Campo caloriesBurned/grossCaloriesBurned deve ser um número >= 0.' },
      };
    }
    grossCalories = Math.round(parsed);
  }

  const normalizedTrainingType = normalizeTrainingType(body.trainingType);
  const isRestOrZero = normalizedTrainingType === 'Descanso' || grossCalories === 0;

  let netCalories: number | null = null;
  let bmrDeducted: number | null = null;

  if (isRestOrZero) {
    grossCalories = 0;
    netCalories = schemaVersion >= 2 || body.netCaloriesBurned !== undefined ? 0 : null;
    bmrDeducted = schemaVersion >= 2 || body.bmrDeductedCalories !== undefined ? 0 : null;
  } else if (grossCalories !== null) {
    const parsedNet = toOptionalFiniteNumber(body.netCaloriesBurned);
    if (parsedNet !== null && parsedNet >= 0) {
      netCalories = Math.round(parsedNet);
      const parsedBmr = toOptionalFiniteNumber(body.bmrDeductedCalories);
      bmrDeducted =
        parsedBmr !== null && parsedBmr >= 0
          ? Math.round(parsedBmr)
          : Math.max(0, grossCalories - netCalories);
    }
  }

  const parsedSleep = toOptionalFiniteNumber(body.sleepHours);
  const parsedWeight = toOptionalFiniteNumber(body.bodyWeightKg);
  const parsedStress = toOptionalFiniteNumber(body.stressLevel);
  const parsedDuration = toOptionalFiniteNumber(body.durationMinutes ?? body.durationMin);
  const parsedRpe = toOptionalFiniteNumber(body.sessionRpe);

  const validSleep = parsedSleep !== null && parsedSleep >= 0 ? parsedSleep : null;
  const validWeight = parsedWeight !== null && parsedWeight > 0 ? parsedWeight : null;
  const validStress =
    parsedStress !== null && parsedStress >= 1 ? Math.min(5, Math.round(parsedStress)) : null;

  const cleanTitle =
    typeof body.workoutTitle === 'string' && body.workoutTitle.trim().length > 0
      ? body.workoutTitle.trim()
      : null;

  const rawActivities =
    !isRestOrZero && Array.isArray(body.activities) && body.activities.length > 0
      ? body.activities
      : [];

  const sanitizedActivities =
    rawActivities.length > 0
      ? (rawActivities as unknown as Prisma.InputJsonValue)
      : Prisma.DbNull;

  const syncedAt = new Date();

  const workoutFields = isRestOrZero
    ? {
        caloriesBurned: 0,
        grossCaloriesBurned: 0,
        netCaloriesBurned: netCalories,
        bmrDeductedCalories: bmrDeducted,
        trainingType: 'Descanso',
        workoutTitle: null,
        workoutDurationMin: null,
        workoutSessionRpe: null,
        workoutSource: sourceApp,
        workoutSyncVersion: schemaVersion,
        workoutActivities: Prisma.DbNull,
        workoutSyncedAt: syncedAt,
      }
    : {
        caloriesBurned: grossCalories,
        grossCaloriesBurned: grossCalories,
        netCaloriesBurned: netCalories,
        bmrDeductedCalories: bmrDeducted,
        trainingType: normalizedTrainingType,
        workoutTitle: cleanTitle,
        workoutDurationMin: parsedDuration !== null ? Math.max(0, Math.round(parsedDuration)) : null,
        workoutSessionRpe: parsedRpe !== null && parsedRpe > 0 ? parsedRpe : null,
        workoutSource: sourceApp,
        workoutSyncVersion: schemaVersion,
        workoutActivities: sanitizedActivities,
        workoutSyncedAt: syncedAt,
      };

  const { sessionsCount } = await store.$transaction(async (tx) => {
    // Idempotência estrita replace_daily_total por (userId, date):
    // limpa todas as sessões anteriores vindas do Personal Trainer nesta data antes de regravar.
    await tx.workoutSession.deleteMany({
      where: {
        userId,
        date,
        source: 'trainer_webhook',
      },
    });

    let insertedSessions = 0;

    if (!isRestOrZero && grossCalories !== null && grossCalories > 0) {
      if (rawActivities.length > 0) {
        for (const item of rawActivities) {
          const itemGross = toOptionalFiniteNumber(item.grossCaloriesBurned);
          const itemCalories = itemGross !== null && itemGross >= 0 ? Math.round(itemGross) : 0;
          const itemNetRaw = toOptionalFiniteNumber(item.netCaloriesBurned);
          const itemNet = itemNetRaw !== null && itemNetRaw >= 0 ? Math.round(itemNetRaw) : null;
          const itemDuration = toOptionalFiniteNumber(item.durationMinutes);

          await tx.workoutSession.create({
            data: {
              userId,
              date,
              externalActivityId: typeof item.id === 'string' ? item.id : null,
              trainingType: mapActivityKindToTrainingType(item.kind, normalizedTrainingType),
              workoutTitle:
                typeof item.title === 'string' && item.title.trim().length > 0
                  ? item.title.trim()
                  : cleanTitle,
              caloriesBurned: itemCalories,
              grossCaloriesBurned: itemCalories,
              netCaloriesBurned: itemNet,
              durationMin: itemDuration !== null ? Math.max(0, Math.round(itemDuration)) : null,
              sessionRpe: parsedRpe !== null && parsedRpe > 0 ? parsedRpe : null,
              source: 'trainer_webhook',
            },
          });
          insertedSessions += 1;
        }
      } else {
        await tx.workoutSession.create({
          data: {
            userId,
            date,
            trainingType: normalizedTrainingType,
            workoutTitle: cleanTitle,
            caloriesBurned: grossCalories,
            grossCaloriesBurned: grossCalories,
            netCaloriesBurned: netCalories,
            durationMin: parsedDuration !== null ? Math.max(0, Math.round(parsedDuration)) : null,
            sessionRpe: parsedRpe !== null && parsedRpe > 0 ? parsedRpe : null,
            source: 'trainer_webhook',
          },
        });
        insertedSessions = 1;
      }
    }

    // Só sobrescreve peso/sono/estresse se o Personal Trainer enviou valor válido (>0).
    await tx.dailyLog.upsert({
      where: {
        userId_date: { userId, date },
      },
      update: {
        ...workoutFields,
        ...(validSleep !== null ? { sleepHours: validSleep } : {}),
        ...(validWeight !== null ? { weight: validWeight } : {}),
        ...(validStress !== null ? { stressLevel: validStress } : {}),
      },
      create: {
        userId,
        date,
        ...workoutFields,
        sleepHours: validSleep,
        weight: validWeight,
        stressLevel: validStress,
      },
    });

    return { sessionsCount: insertedSessions };
  });

  await syncMealsForDay(userId, date);

  const [log, settings] = await Promise.all([
    store.dailyLog.findUnique({ where: { userId_date: { userId, date } } }),
    store.userSettings.findUnique({ where: { userId } }),
  ]);

  const loggingMode = log ? normalizeLoggingMode(log.loggingMode) : 'untracked';

  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      schemaVersion: 2,
      syncMode: 'replace_daily_total',
      date,
      sessionsCount,
      nutrition: {
        date,
        caloriesConsumed: log?.caloriesConsumed ?? null,
        proteinConsumed: log?.proteinConsumed ?? null,
        carbsConsumed: log?.carbsConsumed ?? null,
        fatConsumed: log?.fatConsumed ?? null,
        currentCalorieTarget: settings?.currentCalorieTarget ?? null,
        dietGoal: settings?.goal ?? null,
        weight: log?.weight ?? null,
        sleepHours: log?.sleepHours ?? null,
        stressLevel: log?.stressLevel ?? null,
        trainingType: log?.trainingType ?? null,
        caloriesBurned: log?.caloriesBurned ?? null,
        grossCaloriesBurned: log?.grossCaloriesBurned ?? log?.caloriesBurned ?? null,
        netCaloriesBurned: log?.netCaloriesBurned ?? null,
        bmrDeductedCalories: log?.bmrDeductedCalories ?? null,
        loggingMode,
        adherenceTier: log?.adherenceTier ?? null,
        proteinTier: log?.proteinTier ?? null,
        isEstimated: log ? isEstimatedLoggingMode(loggingMode) : false,
      },
    },
  };
}
