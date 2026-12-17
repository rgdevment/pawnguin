import { CODE_ALPHABET, CODE_LENGTH } from '../shared/protocol';

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

function pick(alphabet: string, length: number): string {
  // Both alphabets have 32 symbols, so a byte modulo 32 stays uniform.
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export function randomCode(): string {
  return pick(CODE_ALPHABET, CODE_LENGTH);
}

export function randomId(): string {
  return pick(ID_ALPHABET, 12);
}

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
