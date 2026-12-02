import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { syncDailyLogFromMeals } from '@/lib/mealSync';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { getPrismaErrorCode, mealPutSchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { id } = await params;
  if (!id || id.startsWith('virtual:')) {
    return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
  }

  const json = await parseJsonBody(request);
  if (!json.ok) return json.response;

  const parsed = mealPutSchema.safeParse(json.data);
  if (!parsed.success) {
    return zodErrorResponse(parsed.error);
  }

  try {
    const meal = await prisma.meal.update({
      where: { id, userId },
      data: {
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.order !== undefined ? { order: parsed.data.order } : {}),
      },
    });

    return NextResponse.json({ meal });
  } catch (err: unknown) {
    if (getPrismaErrorCode(err) === 'P2025') {
      return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
    }
    console.error('[api/meals/[id] PUT] Erro:', err);
    return NextResponse.json({ error: 'Erro ao atualizar refeição.' }, { status: 500 });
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
  if (!id || id.startsWith('virtual:')) {
    return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
  }

  try {
    const meal = await prisma.meal.findFirst({
      where: { id, userId },
      select: { date: true },
    });

    if (!meal) {
      return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
    }

    await prisma.meal.delete({
      where: { id, userId },
    });

    await syncDailyLogFromMeals(userId, meal.date);

    return NextResponse.json({ success: true });
  } catch (err: unknown) {
    if (getPrismaErrorCode(err) === 'P2025') {
      return NextResponse.json({ error: 'Refeição não encontrada.' }, { status: 404 });
    }
    console.error('[api/meals/[id] DELETE] Erro:', err);
    return NextResponse.json({ error: 'Erro ao excluir refeição.' }, { status: 500 });
  }
}
