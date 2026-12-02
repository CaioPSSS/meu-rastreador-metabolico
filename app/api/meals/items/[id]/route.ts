import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { mealItemPutSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { id } = await params;
  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = mealItemPutSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  try {
    const item = await prisma.mealItem.findFirst({
      where: { id, userId },
      include: { meal: true },
    });

    if (!item) {
      return NextResponse.json({ error: 'Item não encontrado.' }, { status: 404 });
    }

    const updatedItem = await prisma.mealItem.update({
      where: { id },
      data: {
        ...(parsed.data.amount !== undefined ? { amount: parsed.data.amount } : {}),
        ...(parsed.data.calories !== undefined ? { calories: parsed.data.calories } : {}),
        ...(parsed.data.protein !== undefined ? { protein: parsed.data.protein } : {}),
        ...(parsed.data.carbs !== undefined ? { carbs: parsed.data.carbs } : {}),
        ...(parsed.data.fat !== undefined ? { fat: parsed.data.fat } : {}),
        ...(parsed.data.fiber !== undefined ? { fiber: parsed.data.fiber } : {}),
      },
    });

    await syncDailyLogFromMeals(userId, item.meal.date);

    return NextResponse.json({ item: updatedItem });
  } catch (err: unknown) {
    console.error('[api/meals/items/[id] PUT] Erro:', err);
    return NextResponse.json({ error: 'Erro ao atualizar item.' }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { id } = await params;
  try {
    const item = await prisma.mealItem.findFirst({
      where: { id, userId },
      include: { meal: true },
    });

    if (!item) {
      return NextResponse.json({ error: 'Item não encontrado.' }, { status: 404 });
    }

    const mealDate = item.meal.date;

    await prisma.mealItem.delete({
      where: { id },
    });

    await syncDailyLogFromMeals(userId, mealDate);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    console.error('[api/meals/items/[id] DELETE] Erro:', err);
    return NextResponse.json({ error: 'Erro ao excluir item da refeição.' }, { status: 500 });
  }
}
