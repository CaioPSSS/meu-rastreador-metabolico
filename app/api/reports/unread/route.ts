import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuthenticatedUser } from '@/lib/serverAuth';

export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const report = await prisma.aiReport.findFirst({
      where: { userId, isRead: false },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({ report });
  } catch (error) {
    console.error('Falha ao buscar relatório não lido.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
