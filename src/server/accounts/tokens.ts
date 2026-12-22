const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

const HANDLE_PATTERN = /^[a-z0-9_]{3,20}$/;

export function normalizeHandle(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const handle = input.trim().toLowerCase();
  return HANDLE_PATTERN.test(handle) ? handle : null;
}

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    keys.set(secret, key);
  }
  return key;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

// The purpose is signed too, so an account cookie never passes as a ranked ticket.
export async function sign(secret: string, purpose: string, fields: readonly string[]): Promise<string> {
  const payload = fields.join('.');
  const mac = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(`${purpose}|${payload}`));
  return `${payload}.${base64url(new Uint8Array(mac))}`;
}

export async function verify(secret: string, purpose: string, token: unknown, fieldCount: number): Promise<string[] | null> {
  if (typeof token !== 'string' || token.length > 512) return null;
  const parts = token.split('.');
  if (parts.length !== fieldCount + 1) return null;
  const mac = fromBase64url(parts.pop()!);
  if (!mac) return null;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), mac, encoder.encode(`${purpose}|${parts.join('.')}`));
  return ok ? parts : null;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const UNBIASED_BYTE_LIMIT = 256 - (256 % CODE_ALPHABET.length);
const CODE_GROUPS = 5;
const CODE_GROUP_LENGTH = 4;
const CODE_LENGTH = CODE_GROUPS * CODE_GROUP_LENGTH;

function groupCode(chars: string): string {
  return chars.match(new RegExp(`.{${CODE_GROUP_LENGTH}}`, 'g'))!.join('-');
}

export function recoveryCode(): string {
  let chars = '';
  while (chars.length < CODE_LENGTH) {
    for (const b of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
      if (b < UNBIASED_BYTE_LIMIT && chars.length < CODE_LENGTH) chars += CODE_ALPHABET[b % CODE_ALPHABET.length];
    }
  }
  return groupCode(chars);
}

export function normalizeRecoveryCode(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const raw = input.toUpperCase().replace(/[\s-]/g, '');
  if (raw.length !== CODE_LENGTH || ![...raw].every((c) => CODE_ALPHABET.includes(c))) return null;
  return groupCode(raw);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomNonce(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(12)));
}
