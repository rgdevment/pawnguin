import type { BoardKey } from '../shared/boards';
import { marksToClaim } from './local-marks';

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  body: T & { error?: string };
}

export async function api<T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<ApiResult<T>> {
  try {
    const res = await fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      ...(init.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }),
    });
    const body = (await res.json().catch(() => ({}))) as T & { error?: string };
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: { error: 'network' } as T & { error?: string } };
  }
}

export interface RankedConfig {
  siteKey: string | null;
  boards: BoardKey[];
}

let config: Promise<RankedConfig | null> | null = null;

export function rankedConfig(): Promise<RankedConfig | null> {
  config ??= api<RankedConfig>('/api/ranked/config').then((r) => {
    if (r.ok) return r.body;
    config = null;
    return null;
  });
  return config;
}

let knownHandle: string | null = null;

/** What the server says now; a failed call is not taken for a closed session. */
export async function checkSession() {
  const res = await api<{ handle: string | null; closed?: true }>('/api/accounts/me');
  if (res.ok) knownHandle = res.body.handle;
  return res;
}

export async function currentHandle(): Promise<string | null> {
  await checkSession();
  return knownHandle;
}

/** The handle from the last `currentHandle()` call, for screens that must decide without waiting. */
export function cachedHandle(): string | null {
  return knownHandle;
}

export async function createAccount(handle: string, turnstile: string, claimLocal: boolean) {
  const res = await api<{ handle: string; recoveryCode: string; claimed: BoardKey[] }>('/api/accounts', {
    method: 'POST',
    body: { handle, turnstile, ...(claimLocal ? { marks: marksToClaim() } : {}) },
  });
  if (res.ok) knownHandle = res.body.handle;
  return res;
}

export async function login(handle: string, code: string) {
  const res = await api<{ handle: string }>('/api/accounts/login', { method: 'POST', body: { handle, code } });
  if (res.ok) knownHandle = res.body.handle;
  return res;
}

/** Only offers a new code: nothing changes, and no session closes, until `confirmCodeChange`. */
export function startCodeChange(code: string) {
  return api<{ recoveryCode: string; proof: string }>('/api/accounts/code', { method: 'POST', body: { code } });
}

export async function confirmCodeChange(proof: string) {
  const res = await api<{ handle: string }>('/api/accounts/code/confirm', { method: 'POST', body: { proof } });
  if (res.ok) knownHandle = res.body.handle;
  return res;
}

export async function logout() {
  const res = await api<{ handle: null }>('/api/accounts/logout', { method: 'POST', body: {} });
  if (res.ok) knownHandle = null;
  return res;
}
