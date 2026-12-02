import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashUserPassword, normalizeEmail } from '@/lib/auth';
import { getAuthenticatedUser } from '@/lib/serverAuth';
import { createUserBodySchema, parseJsonBody, zodErrorResponse } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const currentUser = await getAuthenticatedUser(request);
    if (!currentUser) {
      return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
    }

    if (currentUser.role !== 'owner') {
      return NextResponse.json({ error: 'Acesso restrito ao administrador (Owner).' }, { status: 403 });
    }

    const users = await prisma.appUser.findMany({
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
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

    return NextResponse.json({ users });
  } catch (err) {
    console.error('[api/users GET] Erro:', err);
    return NextResponse.json({ error: 'Erro ao listar usuários.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const currentUser = await getAuthenticatedUser(request);
    if (!currentUser) {
      return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 });
    }

    if (currentUser.role !== 'owner') {
      return NextResponse.json({ error: 'Apenas o Owner pode cadastrar novos usuários.' }, { status: 403 });
    }

    const json = await parseJsonBody(request);
    if (!json.ok) return json.response;

    const parsed = createUserBodySchema.safeParse(json.data);
    if (!parsed.success) {
      return zodErrorResponse(parsed.error);
    }

    const name = parsed.data.name.trim();
    const email = normalizeEmail(parsed.data.email);
    const password = parsed.data.password;

    const existing = await prisma.appUser.findUnique({
      where: { email },
      select: { id: true },
    });

    if (existing) {
      return NextResponse.json(
        { error: 'Já existe um usuário cadastrado com este e-mail.' },
        { status: 409 },
      );
    }

    const created = await prisma.appUser.create({
      data: {
        name,
        email,
        passwordHash: hashUserPassword(password),
        role: 'member',
        isActive: true,
      },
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

    return NextResponse.json({ user: created }, { status: 201 });
  } catch (err) {
    console.error('[api/users POST] Erro:', err);
    return NextResponse.json({ error: 'Erro ao criar usuário.' }, { status: 500 });
  }
}
