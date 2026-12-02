import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuthenticatedUser } from '@/lib/serverAuth';
import { getPrismaErrorCode } from '@/lib/validation';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const { id } = await params;
    if (!id || id.length > 100) {
      return NextResponse.json({ error: 'ID de relatório inválido.' }, { status: 400 });
    }

    const result = await prisma.aiReport.updateMany({
      where: { id, userId },
      data: { isRead: true },
    });
    if (result.count === 0) {
      return NextResponse.json({ error: 'Relatório não encontrado.' }, { status: 404 });
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    if (getPrismaErrorCode(error) === 'P2025') {
      return NextResponse.json({ error: 'Relatório não encontrado.' }, { status: 404 });
    }
    console.error('Falha ao marcar relatório como lido.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
