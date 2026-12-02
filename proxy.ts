import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { isRequestAuthenticated } from '@/lib/auth';

const PUBLIC_API_PREFIXES = [
  '/api/auth/',
  '/api/cron/',
  '/api/integrations/trainer/',
];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Rotas de API que possuem validação própria (login, cron e webhook do trainer)
  if (PUBLIC_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next();
  }

  const isAuthenticated = isRequestAuthenticated(request);

  // Proteção obrigatória de todas as rotas /api/* (independentemente de sufixo/extensão)
  if (pathname.startsWith('/api/')) {
    if (!isAuthenticated) {
      return NextResponse.json(
        { error: 'Não autorizado. Faça login para continuar.' },
        { status: 401 },
      );
    }
    return NextResponse.next();
  }

  // Redirecionar usuário já autenticado que tentar acessar /login (exceto após logout forçado)
  if (pathname === '/login') {
    if (isAuthenticated && !request.nextUrl.searchParams.has('loggedOut')) {
      return NextResponse.redirect(new URL('/', request.url));
    }
    return NextResponse.next();
  }

  // Proteger páginas da aplicação
  if (!isAuthenticated) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  // Garante que /api/:path* SEMPRE passe pelo proxy (sem bypass por extensões como .png/.svg)
  matcher: [
    '/api/:path*',
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
