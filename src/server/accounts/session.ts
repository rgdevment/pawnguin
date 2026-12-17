import { normalizeHandle, sign, verify } from './tokens';

export const SESSION_COOKIE = 'pg_account';
const PURPOSE = 'account-v1';
const MAX_AGE_S = 400 * 24 * 60 * 60;

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

export async function sessionHandle(request: Request, secret: string | undefined): Promise<string | null> {
  if (!secret) return null;
  const fields = await verify(secret, PURPOSE, readCookie(request, SESSION_COOKIE), 2);
  if (!fields || !(Date.now() - Number(fields[1]) <= MAX_AGE_S * 1000)) return null;
  return normalizeHandle(fields[0]);
}

function attributes(request: Request, maxAge: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export async function sessionCookie(request: Request, secret: string, handle: string): Promise<string> {
  const token = await sign(secret, PURPOSE, [handle, String(Date.now())]);
  return `${SESSION_COOKIE}=${token}; ${attributes(request, MAX_AGE_S)}`;
}

export function clearedSessionCookie(request: Request): string {
  return `${SESSION_COOKIE}=; ${attributes(request, 0)}`;
}
