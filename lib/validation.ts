import { z } from 'zod';
import { NextResponse } from 'next/server';
import { isValidCalendarISODate, isFutureISODate } from './dateUtils';

// ---------------------------------------------------------------------------
// Schemas Zod compartilhados pelas 20 rotas de API
// ---------------------------------------------------------------------------

export const isoDateSchema = z
  .string()
  .refine(isValidCalendarISODate, { message: 'Data inválida (formato esperado: YYYY-MM-DD válido no calendário).' });

export const nonFutureIsoDateSchema = isoDateSchema.refine(
  (d) => !isFutureISODate(d),
  { message: 'Datas futuras não são permitidas.' },
);

const optionalNullableNumber = (min: number, max: number) =>
  z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (val === null || val === '') return null;
      const n = Number(val);
      return Number.isFinite(n) ? n : Number.NaN;
    },
    z.number().finite().min(min).max(max).nullable().optional(),
  );

export const loginBodySchema = z.object({
  email: z.string().trim().email('E-mail inválido.').max(200),
  password: z.string().min(1, 'Senha obrigatória.').max(256),
});

export const setupOwnerBodySchema = z.object({
  name: z.string().trim().min(2, 'Informe seu nome (mínimo 2 caracteres).').max(120),
  email: z.string().trim().email('Informe um e-mail válido.').max(200),
  password: z.string().min(6, 'A nova senha pessoal deve ter pelo menos 6 caracteres.').max(256),
  serverPassword: z.string().min(1, 'Informe a senha atual do servidor (APP_PASSWORD).').max(256),
});

export const createUserBodySchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome (mínimo 2 caracteres).').max(120),
  email: z.string().trim().email('Informe um e-mail válido.').max(200),
  password: z.string().min(6, 'A senha inicial deve ter pelo menos 6 caracteres.').max(256),
});

export const patchUserBodySchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  isActive: z.boolean().optional(),
  currentPassword: z.string().min(1).max(256).optional(),
  newPassword: z.string().min(6, 'A nova senha deve ter pelo menos 6 caracteres.').max(256).optional(),
});

export const setupPostSchema = z.object({
  age: z.coerce.number().finite().int().min(12).max(120),
  height: z.coerce.number().finite().min(100).max(250),
  weight: z.coerce.number().finite().min(25).max(350),
  gender: z.enum(['M', 'F']),
  activityLevel: z.coerce.number().finite().min(1.0).max(2.5),
  goal: z.enum(['loss', 'maintenance', 'gain']),
  weeklyRate: z.coerce.number().finite().min(-2.0).max(2.0),
});

export const setupPatchSchema = z
  .object({
    age: z.coerce.number().finite().int().min(12).max(110).optional(),
    height: z.coerce.number().finite().min(100).max(250).optional(),
    gender: z.enum(['M', 'F']).optional(),
    activityLevel: z.coerce.number().finite().min(1.1).max(2.5).optional(),
    goal: z.enum(['loss', 'maintenance', 'gain']).optional(),
    weeklyRate: z.coerce.number().finite().min(-2.0).max(2.0).optional(),
    currentCalorieTarget: z.coerce.number().finite().int().min(1000).max(6500).optional(),
    recalculateTarget: z.boolean().optional(),
    recalcReason: z.string().trim().max(40).optional(),
    adherenceScaleConfig: z
      .object({
        caloriesPct: z
          .object({
            below: z.coerce.number().finite().min(-100).max(0).optional(),
            on_target: z.coerce.number().finite().min(-30).max(30).optional(),
            minor_deviation: z.coerce.number().finite().min(0).max(100).optional(),
            off_diet: z.coerce.number().finite().min(0).max(200).optional(),
            binge: z.coerce.number().finite().min(0).max(300).optional(),
          })
          .optional(),
        proteinFactor: z
          .object({
            low: z.coerce.number().finite().min(0).max(3).optional(),
            normal: z.coerce.number().finite().min(0).max(3).optional(),
            high: z.coerce.number().finite().min(0).max(3).optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: 'Nenhum campo válido fornecido para atualização.',
  });

export const dailyLogPostSchema = z.object({
  date: isoDateSchema,
  weight: optionalNullableNumber(20, 350),
  caloriesBurned: optionalNullableNumber(0, 10000),
  trainingType: z
    .enum(['Descanso', 'Musculação', 'Corrida', 'Híbrido', 'Livre'])
    .optional(),
  sleepHours: optionalNullableNumber(0, 24),
  waterIntake: optionalNullableNumber(0, 20000),
  stressLevel: optionalNullableNumber(1, 5),
  mood: z
    .preprocess(
      (v) => (v === '' ? null : v),
      z.string().trim().max(40).nullable().optional(),
    ),
  waistCircumference: optionalNullableNumber(30, 250),
});

const recallBreakdownItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  estimatedPortion: z.string().trim().max(100).optional(),
  calories: z.coerce.number().finite().min(0),
  protein: z.coerce.number().finite().min(0),
  carbs: z.coerce.number().finite().min(0),
  fat: z.coerce.number().finite().min(0),
});

export const retrospectiveEntrySchema = z.object({
  date: nonFutureIsoDateSchema,
  adherenceTier: z.enum(['below', 'on_target', 'minor_deviation', 'off_diet', 'binge']),
  proteinTier: z.enum(['low', 'normal', 'high']).nullable().optional(),
  mode: z.enum(['scale', 'recall', 'partial']).optional(),
  estimatedCalories: z.number().finite().min(0).nullable().optional(),
  estimatedProtein: z.number().finite().min(0).nullable().optional(),
  minCalories: z.number().finite().min(0).nullable().optional(),
  maxCalories: z.number().finite().min(0).nullable().optional(),
  recallText: z.string().max(2000).nullable().optional(),
  recallBreakdown: z.array(recallBreakdownItemSchema).max(50).nullable().optional(),
});

export const retrospectivePostSchema = z.union([
  z.object({
    entries: z.array(retrospectiveEntrySchema).min(1).max(31),
  }),
  retrospectiveEntrySchema,
]);

export const dietaryRecallPostSchema = z.object({
  date: nonFutureIsoDateSchema,
  recallText: z.string().trim().min(5, 'Descreva brevemente o que você comeu.').max(2000),
  adherenceTier: z.enum(['below', 'on_target', 'minor_deviation', 'off_diet', 'binge']),
  proteinTier: z.enum(['low', 'normal', 'high']).nullable().optional(),
  isPartial: z.boolean().optional(),
});

const mealItemInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  amount: z.coerce.number().finite().min(0).max(50000).default(1),
  unit: z.string().trim().min(1).max(40).default('g'),
  calories: z.coerce.number().finite().min(0),
  protein: z.coerce.number().finite().min(0).default(0),
  carbs: z.coerce.number().finite().min(0).default(0),
  fat: z.coerce.number().finite().min(0).default(0),
  fiber: optionalNullableNumber(0, 1000),
  foodItemId: z.string().trim().max(100).nullable().optional(),
  source: z.enum(['catalog', 'custom', 'quick_add', 'vision_ai', 'barcode', 'ocr']).optional(),
  isQuickAdd: z.boolean().optional(),
});

export const mealPostSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('create_meal'),
    date: isoDateSchema,
    name: z.string().trim().min(1).max(80),
  }),
  z.object({
    action: z.literal('add_item'),
    mealId: z.string().trim().min(1).max(120),
    date: isoDateSchema.optional(),
    ...mealItemInputSchema.shape,
  }),
  z.object({
    action: z.literal('add_items_batch'),
    mealId: z.string().trim().min(1).max(120),
    date: isoDateSchema.optional(),
    items: z.array(mealItemInputSchema).min(1).max(50),
  }),
]);

export const mealPutSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  order: z.coerce.number().finite().int().min(0).max(100).optional(),
});

export const mealItemPutSchema = z.object({
  amount: z.coerce.number().finite().min(0.01).max(50000).optional(),
  calories: z.coerce.number().finite().min(0).optional(),
  protein: z.coerce.number().finite().min(0).optional(),
  carbs: z.coerce.number().finite().min(0).optional(),
  fat: z.coerce.number().finite().min(0).optional(),
  fiber: optionalNullableNumber(0, 1000),
});

export const foodPostSchema = z.object({
  name: z.string().trim().min(1).max(150),
  brand: z.string().trim().max(100).nullable().optional(),
  barcode: z.string().trim().max(40).nullable().optional(),
  servingSize: z.coerce.number().finite().positive().max(10000).default(100),
  servingUnit: z.string().trim().min(1).max(30).default('g'),
  calories: z.coerce.number().finite().min(0).max(20000),
  protein: z.coerce.number().finite().min(0).max(2000),
  carbs: z.coerce.number().finite().min(0).max(2000).default(0),
  fat: z.coerce.number().finite().min(0).max(2000).default(0),
  fiber: optionalNullableNumber(0, 1000),
  sodium: optionalNullableNumber(0, 100000),
});

export const imageAiPostSchema = z.object({
  image: z
    .string()
    .min(10, 'Imagem em base64 não fornecida.')
    .max(3_200_000, 'Imagem muito grande. Reduza a resolução ou envie uma foto menor.')
    .refine(
      (s) => !s.startsWith('data:') || /^data:image\/(jpeg|jpg|png|webp|gif|heic);base64,/i.test(s),
      { message: 'Formato de imagem inválido.' },
    ),
  userContext: z.string().trim().max(500).optional(),
  mealName: z.string().trim().max(80).optional(),
});

export const trainerActivityItemSchema = z.object({
  id: z.string().trim().max(120).optional(),
  kind: z.string().trim().max(60).optional(),
  title: z.string().trim().max(240).nullable().optional(),
  durationMinutes: optionalNullableNumber(0, 1440),
  grossCaloriesBurned: optionalNullableNumber(0, 10000),
  netCaloriesBurned: optionalNullableNumber(0, 10000),
  caloriesSource: z.string().trim().max(60).nullable().optional(),
});

export const trainerActivityPostSchema = z.object({
  schemaVersion: z.coerce.number().int().min(1).max(10).optional(),
  syncMode: z.string().trim().max(60).optional(),
  sourceApp: z.string().trim().max(80).optional(),
  userEmail: z.string().trim().max(200).nullable().optional(),
  athleteProfileId: z.string().trim().max(120).nullable().optional(),
  date: isoDateSchema,
  caloriesBurned: optionalNullableNumber(0, 10000),
  grossCaloriesBurned: optionalNullableNumber(0, 10000),
  netCaloriesBurned: optionalNullableNumber(0, 10000),
  bmrDeductedCalories: optionalNullableNumber(0, 5000),
  trainingType: z.string().trim().min(1).max(60).nullable().optional(),
  workoutTitle: z.string().trim().max(240).nullable().optional(),
  durationMinutes: optionalNullableNumber(0, 1440),
  durationMin: optionalNullableNumber(0, 1440),
  sessionRpe: optionalNullableNumber(0, 10),
  sleepHours: optionalNullableNumber(0, 24),
  bodyWeightKg: optionalNullableNumber(0, 350),
  stressLevel: optionalNullableNumber(0, 5),
  activities: z.array(trainerActivityItemSchema).max(30).nullable().optional(),
});

/**
 * Faz o parse seguro do corpo JSON de uma requisição, retornando 400 se o JSON for inválido.
 */
export async function parseJsonBody(
  request: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; response: NextResponse }> {
  try {
    const data = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Corpo JSON inválido.' }, { status: 400 }),
    };
  }
}

/**
 * Converte erros de validação Zod em resposta HTTP 400 padronizada.
 */
export function zodErrorResponse(error: z.ZodError): NextResponse {
  const first = error.issues[0];
  const message = first?.message || 'Dados inválidos na requisição.';
  return NextResponse.json({ error: message, issues: error.issues }, { status: 400 });
}

/**
 * Detecta códigos de erro conhecidos do Prisma (ex.: P2025 registro não encontrado, P2002 duplicado).
 */
export function getPrismaErrorCode(error: unknown): string | null {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return null;
}
