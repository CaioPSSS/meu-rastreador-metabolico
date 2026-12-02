import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { isValidCalendarISODate } from '@/lib/dateUtils';
import { mealPostSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

export const dynamic = 'force-dynamic';

const DEFAULT_MEAL_NAMES = [
  'Café da Manhã',
  'Almoço',
  'Lanche da Tarde',
  'Jantar',
];

const VIRTUAL_MEAL_PREFIX = 'virtual:';

function buildVirtualMealId(date: string, order: number, name: string): string {
  return `${VIRTUAL_MEAL_PREFIX}${date}:${order}:${name}`;
}

function parseVirtualMealId(mealId: string): { date: string; order: number; name: string } | null {
  if (!mealId.startsWith(VIRTUAL_MEAL_PREFIX)) return null;
  const rest = mealId.slice(VIRTUAL_MEAL_PREFIX.length);
  const firstColon = rest.indexOf(':');
  const secondColon = firstColon !== -1 ? rest.indexOf(':', firstColon + 1) : -1;
  if (firstColon === -1 || secondColon === -1) return null;

  const date = rest.slice(0, firstColon);
  const order = Number(rest.slice(firstColon + 1, secondColon));
  const name = rest.slice(secondColon + 1).trim();

  if (!isValidCalendarISODate(date) || !Number.isInteger(order) || order < 0 || !name) {
    return null;
  }
  return { date, order, name };
}

/**
 * GET /api/meals?date=YYYY-MM-DD
 * 100% READ-ONLY (AUD-P1-16): nunca cria, mescla ou deleta linhas no PostgreSQL.
 * Quando o dia ainda não tem refeições persistidas, devolve os 4 slots virtuais padrão
 * que serão materializados sob demanda apenas no primeiro POST.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { searchParams } = new URL(request.url);
  const date = searchParams.get('date');

  if (!date || !isValidCalendarISODate(date)) {
    return NextResponse.json(
      { error: 'Parâmetro date inválido (formato esperado: YYYY-MM-DD).' },
      { status: 400 },
    );
  }

  try {
    const persistedMeals = await prisma.meal.findMany({
      where: { userId, date },
      include: {
        items: {
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { order: 'asc' },
    });

    const meals =
      persistedMeals.length > 0
        ? persistedMeals
        : DEFAULT_MEAL_NAMES.map((name, order) => ({
            id: buildVirtualMealId(date, order, name),
            date,
            name,
            order,
            items: [],
          }));

    let totalCalories = 0;
    let totalProtein = 0;
    let totalCarbs = 0;
    let totalFat = 0;
    let totalFiber = 0;

    for (const meal of meals) {
      for (const item of meal.items) {
        totalCalories += item.calories || 0;
        totalProtein += item.protein || 0;
        totalCarbs += item.carbs || 0;
        totalFat += item.fat || 0;
        totalFiber += item.fiber || 0;
      }
    }

    return NextResponse.json({
      meals,
      totals: {
        calories: Math.round(totalCalories),
        protein: Math.round(totalProtein * 10) / 10,
        carbs: Math.round(totalCarbs * 10) / 10,
        fat: Math.round(totalFat * 10) / 10,
        fiber: Math.round(totalFiber * 10) / 10,
      },
    });
  } catch (err) {
    console.error('[api/meals GET] Erro:', err);
    return NextResponse.json({ error: 'Erro ao carregar refeições.' }, { status: 500 });
  }
}

/**
 * Resolve um mealId real ou virtual (materializando as 4 refeições padrão caso necessário)
 * e retorna o ID persistido + data autoritativa do banco (nunca confia em body.date).
 */
async function resolvePersistedMeal(
  mealId: string,
  userId: string,
): Promise<{ id: string; date: string } | null> {
  const virtual = parseVirtualMealId(mealId);
  if (virtual) {
    const existingForDate = await prisma.meal.findMany({
      where: { userId, date: virtual.date },
      orderBy: { order: 'asc' },
    });

    const matchedExisting = existingForDate.find(
      (m) => m.name.toLowerCase() === virtual.name.toLowerCase(),
    );
    if (matchedExisting) {
      return { id: matchedExisting.id, date: matchedExisting.date };
    }

    // Materializa os 4 slots padrão para manter consistência visual ao iniciar o dia
    if (existingForDate.length === 0) {
      let targetId: string | null = null;
      for (let i = 0; i < DEFAULT_MEAL_NAMES.length; i++) {
        const slotName = DEFAULT_MEAL_NAMES[i];
        const created = await prisma.meal.create({
          data: { userId, date: virtual.date, name: slotName, order: i },
        });
        if (slotName.toLowerCase() === virtual.name.toLowerCase()) {
          targetId = created.id;
        }
      }
      if (targetId) {
        return { id: targetId, date: virtual.date };
      }
    }

    const created = await prisma.meal.create({
      data: {
        userId,
        date: virtual.date,
        name: virtual.name,
        order: virtual.order,
      },
    });
    return { id: created.id, date: created.date };
  }

  const persisted = await prisma.meal.findFirst({
    where: { id: mealId, userId },
    select: { id: true, date: true },
  });
  return persisted;
}

export async function POST(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = mealPostSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  const data = parsed.data;

  try {
    // Ação 1: Criar nova refeição personalizada
    if (data.action === 'create_meal') {
      const existingCount = await prisma.meal.count({ where: { userId, date: data.date } });

      // Se o dia ainda estava totalmente virtual, materializa as 4 padrão antes de adicionar a nova
      let nextOrder = existingCount;
      if (existingCount === 0) {
        for (let i = 0; i < DEFAULT_MEAL_NAMES.length; i++) {
          await prisma.meal.create({
            data: { userId, date: data.date, name: DEFAULT_MEAL_NAMES[i], order: i },
          });
        }
        nextOrder = DEFAULT_MEAL_NAMES.length;
      }

      const meal = await prisma.meal.create({
        data: {
          userId,
          date: data.date,
          name: data.name,
          order: nextOrder,
        },
        include: { items: true },
      });

      return NextResponse.json({ meal }, { status: 201 });
    }

    // Ação 2: Adicionar item à refeição (Alimento ou Quick Add)
    if (data.action === 'add_item') {
      const resolvedMeal = await resolvePersistedMeal(data.mealId, userId);
      if (!resolvedMeal) {
        return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
      }

      const item = await prisma.mealItem.create({
        data: {
          userId,
          mealId: resolvedMeal.id,
          name: data.name,
          amount: data.amount,
          unit: data.unit,
          calories: data.calories,
          protein: data.protein,
          carbs: data.carbs,
          fat: data.fat,
          fiber: data.fiber ?? null,
          foodItemId: data.foodItemId ?? null,
          source: data.source ?? (data.isQuickAdd ? 'quick_add' : 'catalog'),
          isQuickAdd: Boolean(data.isQuickAdd),
        },
      });

      // Sincroniza sempre usando a data autoritativa do registro Meal no banco
      await syncDailyLogFromMeals(userId, resolvedMeal.date);

      return NextResponse.json({ item }, { status: 201 });
    }

    // Ação 3: Adicionar múltiplos itens em lote (ex.: Visão Computacional IA)
    if (data.action === 'add_items_batch') {
      const resolvedMeal = await resolvePersistedMeal(data.mealId, userId);
      if (!resolvedMeal) {
        return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
      }

      const dataToInsert = data.items.map((it) => ({
        userId,
        mealId: resolvedMeal.id,
        name: it.name,
        amount: it.amount,
        unit: it.unit,
        calories: it.calories,
        protein: it.protein,
        carbs: it.carbs,
        fat: it.fat,
        fiber: it.fiber ?? null,
        foodItemId: it.foodItemId ?? null,
        source: it.source ?? (it.isQuickAdd ? 'quick_add' : 'catalog'),
        isQuickAdd: Boolean(it.isQuickAdd),
      }));

      await prisma.mealItem.createMany({
        data: dataToInsert,
      });

      await syncDailyLogFromMeals(userId, resolvedMeal.date);

      return NextResponse.json({ success: true, count: dataToInsert.length }, { status: 201 });
    }

    return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 });
  } catch (err: unknown) {
    console.error('[api/meals POST] Erro:', err);
    return NextResponse.json({ error: 'Erro ao processar refeição.' }, { status: 500 });
  }
}
