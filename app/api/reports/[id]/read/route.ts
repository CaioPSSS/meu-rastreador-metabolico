import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireApiAuth } from '@/lib/auth';
import { getPrismaErrorCode } from '@/lib/validation';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  try {
    const { id } = await params;
    if (!id || id.length > 100) {
      return NextResponse.json({ error: 'ID de relatório inválido.' }, { status: 400 });
    }

    await prisma.aiReport.update({
      where: { id },
      data: { isRead: true },
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    if (getPrismaErrorCode(error) === 'P2025') {
      return NextResponse.json({ error: 'Relatório não encontrado.' }, { status: 404 });
    }
    console.error('Falha ao marcar relatório como lido.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
