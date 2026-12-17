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
  config ??= api<RankedConfig>('/api/ranked/config').then((r) => (r.ok ? r.body : null));
  return config;
}

export async function currentHandle(): Promise<string | null> {
  const res = await api<{ handle: string | null }>('/api/accounts/me');
  return res.ok ? res.body.handle : null;
}

export function createAccount(handle: string, turnstile: string, claimLocal: boolean) {
  return api<{ handle: string; recoveryCode: string; claimed: BoardKey[] }>('/api/accounts', {
    method: 'POST',
    body: { handle, turnstile, ...(claimLocal ? { marks: marksToClaim() } : {}) },
  });
}

export function recoverAccount(handle: string, code: string) {
  return api<{ handle: string }>('/api/accounts/recover', { method: 'POST', body: { handle, code } });
}

export function logout() {
  return api<{ handle: null }>('/api/accounts/logout', { method: 'POST', body: {} });
}
