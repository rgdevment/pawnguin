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

// Rejection sampling keeps every value equally likely.
export function randomInt(max: number): number {
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  const buffer = new Uint32Array(1);
  for (;;) {
    const value = crypto.getRandomValues(buffer)[0] as number;
    if (value < limit) return value % max;
  }
}

export function shuffled<T>(items: readonly T[]): T[] {
  const order = [...items];
  for (let i = order.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
