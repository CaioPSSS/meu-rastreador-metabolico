import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashUserPassword, verifyUserPassword } from '@/lib/auth';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { parseJsonBody, patchUserBodySchema, zodErrorResponse } from '@/lib/validation';

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const currentUser = await getAuthenticatedUser(request);
    if (!currentUser) {
      return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
    }

    const { id } = await params;
    const isSelf = currentUser.id === id;
    const isOwner = currentUser.role === 'owner';

    if (!isSelf && !isOwner) {
      return NextResponse.json({ error: 'Sem permissão para alterar este usuário.' }, { status: 403 });
    }

    const target = await prisma.appUser.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        passwordHash: true,
      },
    });

    if (!target) {
      return NextResponse.json({ error: 'Usuário não encontrado.' }, { status: 404 });
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = patchUserBodySchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const body = parsed.data;
    const updateData: {
      name?: string;
      isActive?: boolean;
      passwordHash?: string;
    } = {};

    if (typeof body.name === 'string') {
      updateData.name = body.name.trim();
    }

    if (typeof body.isActive === 'boolean') {
      if (!isOwner) {
        return NextResponse.json(
          { error: 'Apenas o Owner pode ativar ou desativar usuários.' },
          { status: 403 },
        );
      }
      if (target.role === 'owner' && body.isActive === false) {
        return NextResponse.json(
          { error: 'Não é permitido desativar a conta Owner.' },
          { status: 400 },
        );
      }
      updateData.isActive = body.isActive;
    }

    if (typeof body.newPassword === 'string' && body.newPassword.length > 0) {
      if (isSelf && typeof body.currentPassword === 'string') {
        if (!verifyUserPassword(body.currentPassword, target.passwordHash)) {
          return NextResponse.json({ error: 'Senha atual incorreta.' }, { status: 400 });
        }
      } else if (isSelf && !isOwner) {
        return NextResponse.json(
          { error: 'Informe sua senha atual para alterá-la.' },
          { status: 400 },
        );
      } else if (!isOwner) {
        return NextResponse.json({ error: 'Sem permissão para redefinir senha.' }, { status: 403 });
      }

      updateData.passwordHash = hashUserPassword(body.newPassword);
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'Nenhuma alteração informada.' }, { status: 400 });
    }

    const updated = await prisma.appUser.update({
      where: { id },
      data: updateData,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    return NextResponse.json({ user: updated });
  } catch (err) {
    console.error('[api/users/[id] PATCH] Erro:', err);
    return NextResponse.json({ error: 'Erro ao atualizar usuário.' }, { status: 500 });
  }
}
