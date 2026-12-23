import { normalizeHandle, sha256Hex, sign, verify } from './tokens';

export const SESSION_COOKIE = 'pg_account';
const PURPOSE = 'account-v2';
const MAX_AGE_S = 400 * 24 * 60 * 60;

export function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return null;
}

// Derived from the recovery code's hash, so changing the code closes every session without storing any.
export async function sessionKey(codeHash: string): Promise<string> {
  return (await sha256Hex(`session|${codeHash}`)).slice(0, 32);
}

export type SessionCheck = (handle: string, key: string) => Promise<boolean>;

/** What a signed, unexpired cookie says; only the account's current code tells whether that session is still open. */
export async function readSession(request: Request, secret: string | undefined): Promise<{ handle: string; key: string } | null> {
  if (!secret) return null;
  const fields = await verify(secret, PURPOSE, readCookie(request, SESSION_COOKIE), 3);
  if (!fields || !(Date.now() - Number(fields[1]) <= MAX_AGE_S * 1000)) return null;
  const handle = normalizeHandle(fields[0]);
  return handle ? { handle, key: fields[2]! } : null;
}

export async function sessionHandle(request: Request, secret: string | undefined, isOpen: SessionCheck): Promise<string | null> {
  const session = await readSession(request, secret);
  return session && (await isOpen(session.handle, session.key)) ? session.handle : null;
}

function attributes(request: Request, maxAge: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export async function sessionCookie(request: Request, secret: string, handle: string, codeHash: string): Promise<string> {
  const token = await sign(secret, PURPOSE, [handle, String(Date.now()), await sessionKey(codeHash)]);
  return `${SESSION_COOKIE}=${token}; ${attributes(request, MAX_AGE_S)}`;
}

export function clearedSessionCookie(request: Request): string {
  return `${SESSION_COOKIE}=; ${attributes(request, 0)}`;
}
