export const MAX_MESSAGE_BYTES = 2048;
export const MAX_NAME_LENGTH = 24;

// No 0/O or 1/I: codes are read aloud and typed on phones.
export const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 4;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export function normalizeCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

export function cleanName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length === 0) return null;
  return Array.from(name).slice(0, MAX_NAME_LENGTH).join('');
}

export type ClientMessage =
  | { t: 'hello'; name: string; token?: string }
  | { t: 'sit' }
  | { t: 'stand' }
  | { t: 'move'; move: unknown; clientTime?: number }
  | { t: 'reset' };

export type Mark = 0 | 1;
export type Outcome = { kind: 'win'; seat: Mark; line: readonly number[] } | { kind: 'draw' };

export interface PublicPlayer {
  id: string;
  name: string;
  online: boolean;
}

export interface PublicBoard {
  round: number;
  cells: (Mark | null)[];
  turn: Mark;
  outcome: Outcome | null;
  moves: number;
  lastMoveAt: number | null;
}

export interface PublicState {
  code: string;
  players: PublicPlayer[];
  seats: (string | null)[];
  board: PublicBoard;
}

export type RejectReason =
  | 'not-seated'
  | 'not-your-turn'
  | 'occupied'
  | 'game-over'
  | 'bad-move'
  | 'no-free-seat'
  | 'waiting-for-players'
  | 'seat-held'
  | 'game-in-progress';

export type ErrorReason = 'bad-message' | 'too-large' | 'hello-first' | 'bad-name' | 'room-full' | 'rate-limited';

export type ServerMessage =
  | { t: 'welcome'; you: { id: string; name: string }; token: string; state: PublicState }
  | { t: 'state'; state: PublicState }
  | { t: 'rejected'; reason: RejectReason }
  | { t: 'error'; reason: ErrorReason };

export function parseClientMessage(raw: string | ArrayBuffer): ClientMessage | null {
  if (typeof raw !== 'string') return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  switch (msg['t']) {
    case 'hello': {
      if (typeof msg['name'] !== 'string') return null;
      const token = msg['token'];
      if (token === undefined) return { t: 'hello', name: msg['name'] };
      if (typeof token !== 'string' || token.length > 128) return null;
      return { t: 'hello', name: msg['name'], token };
    }
    case 'sit':
    case 'stand':
    case 'reset':
      return { t: msg['t'] };
    case 'move': {
      const clientTime = msg['clientTime'];
      if (typeof clientTime === 'number' && Number.isSafeInteger(clientTime) && clientTime > 0) {
        return { t: 'move', move: msg['move'], clientTime };
      }
      return { t: 'move', move: msg['move'] };
    }
    default:
      return null;
  }
}
