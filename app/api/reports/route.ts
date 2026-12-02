import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuthenticatedUser } from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

/**
 * GET /api/reports
 * Retorna o arquivo histórico de relatórios semanais da IA (mais recentes primeiro) + contagem de não lidos.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  const { searchParams } = new URL(request.url);
  const rawLimit = parseInt(searchParams.get('limit') || '30', 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(100, rawLimit)) : 30;

  try {
    const [reports, unreadCount] = await Promise.all([
      prisma.aiReport.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        select: {
          id: true,
          createdAt: true,
          content: true,
          isRead: true,
          weekSummary: true,
          recommendations: true,
          recalibration: true,
        },
      }),
      prisma.aiReport.count({ where: { userId, isRead: false } }),
    ]);

    return NextResponse.json({
      reports: reports.map((r) => ({
        ...r,
        createdAt: r.createdAt.toISOString(),
      })),
      unreadCount,
    });
  } catch (err) {
    console.error('[api/reports GET] Erro ao listar relatórios:', err);
    return NextResponse.json({ error: 'Erro ao carregar histórico de relatórios.' }, { status: 500 });
  }
}
