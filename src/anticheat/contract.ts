export const ANTICHEAT_CONTRACT_VERSION = 1;
export const ANTICHEAT_TIMEOUT_MS = 2000;

export type AnticheatMode = 'solo' | 'room';

export interface AnticheatMove {
  move: unknown;
  serverTime: number;
  clientTime?: number;
}

export interface AnticheatResult {
  won?: boolean;
  timeMs?: number;
  score?: number;
}

export interface AnticheatRequest {
  version: typeof ANTICHEAT_CONTRACT_VERSION;
  roomId: string;
  gameId: string;
  mode: AnticheatMode;
  playerId: string;
  attemptId: string;
  seed?: string;
  startedAt: number;
  moves: AnticheatMove[];
  result: AnticheatResult;
}

export type AnticheatVerdict = 'ok' | 'suspect' | 'reject';

export interface AnticheatResponse {
  verdict: AnticheatVerdict;
  reasons: string[];
}

export const EMPTY_ANTICHEAT_RESPONSE: AnticheatResponse = { verdict: 'ok', reasons: [] };

export type ThreeInARowGameId = 'three-in-a-row';
export type KnightTourGameId = 'knight-tour';
export type MagicSquareGameId = 'magic-square';

type BoardFile = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h';
type BoardRank = '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8';
export type Square = `${BoardFile}${BoardRank}`;

// Starting square, on an 8×8 board unless prefixed by its size n (5 to 8): "e4" or "6:c3".
export type KnightTourSeed = Square | `${5 | 6 | 7 | 8}:${Square}`;

// The starting square is not a move. `won` only when all n×n squares were visited; `score` counts visited squares, the start included.
export interface KnightTourMove {
  to: Square;
}

export interface KnightTourRequest extends AnticheatRequest {
  gameId: KnightTourGameId;
  seed: KnightTourSeed;
  moves: (AnticheatMove & { move: KnightTourMove })[];
}

// Size n, optionally followed by fixed cells as index=value: "3" or "3:0=8,4=5".
export type MagicSquareSeed = `${number}` | `${number}:${string}`;

// `value: null` clears the cell. `won` only when 1..n² are used once and every line sums n(n²+1)/2.
export interface MagicSquareMove {
  cell: number;
  value: number | null;
}

export interface MagicSquareRequest extends AnticheatRequest {
  gameId: MagicSquareGameId;
  seed: MagicSquareSeed;
  moves: (AnticheatMove & { move: MagicSquareMove })[];
}
