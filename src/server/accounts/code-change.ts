import { normalizeHandle, sign, verify } from './tokens';

const PURPOSE = 'code-change-v1';
export const CODE_CHANGE_TTL_MS = 10 * 60 * 1000;

export interface CodeChange {
  handle: string;
  currentHash: string;
  nextHash: string;
  expired: boolean;
}

export function issueCodeChange(secret: string, handle: string, currentHash: string, nextHash: string, now = Date.now()): Promise<string> {
  return sign(secret, PURPOSE, [handle, currentHash, nextHash, String(now)]);
}

export async function readCodeChange(secret: string, token: unknown, now = Date.now()): Promise<CodeChange | null> {
  const fields = await verify(secret, PURPOSE, token, 4);
  if (!fields) return null;
  const [rawHandle, currentHash, nextHash, issuedAt] = fields as [string, string, string, string];
  const handle = normalizeHandle(rawHandle);
  if (!handle) return null;
  return { handle, currentHash, nextHash, expired: !(now - Number(issuedAt) <= CODE_CHANGE_TTL_MS) };
}
