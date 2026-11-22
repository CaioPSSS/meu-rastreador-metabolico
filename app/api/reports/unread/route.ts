import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireApiAuth } from '@/lib/auth';

export async function GET(request: NextRequest) {
  const authError = requireApiAuth(request);
  if (authError) return authError;

  try {
    const report = await prisma.aiReport.findFirst({
      where: { isRead: false },
      orderBy: { createdAt: 'desc' },
    });

    return NextResponse.json({ report });
  } catch (error) {
    console.error('Falha ao buscar relatório não lido.', error);
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
