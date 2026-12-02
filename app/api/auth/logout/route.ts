import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME } from '@/lib/auth';

export async function POST() {
  const response = NextResponse.json({ success: true });
  response.cookies.delete(SESSION_COOKIE_NAME);
  return response;
}

export async function GET(request: NextRequest) {
  const response = NextResponse.redirect(new URL('/login?loggedOut=1', request.url));
  response.cookies.delete(SESSION_COOKIE_NAME);
  return response;
}
