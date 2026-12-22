import type { AnticheatResult } from '../anticheat/contract';

export const RANKED_BOARDS = ['knight-tour-5', 'knight-tour-6', 'knight-tour-7', 'knight-tour-8', 'magic-square-3', 'magic-square-4'] as const;
export type BoardKey = (typeof RANKED_BOARDS)[number];

export const RANKED_GAMES = ['knight-tour', 'magic-square'] as const;
export type RankedGame = (typeof RANKED_GAMES)[number];

export function isBoardKey(value: unknown): value is BoardKey {
  return typeof value === 'string' && (RANKED_BOARDS as readonly string[]).includes(value);
}

export function isRankedGame(value: unknown): value is RankedGame {
  return typeof value === 'string' && (RANKED_GAMES as readonly string[]).includes(value);
}

// A ranking only compares the same game on the same size: seeds are "e4" or "6:c3", and "3" or "3:0=8".
export function boardKey(gameId: string, seed: string | null | undefined): BoardKey | null {
  if (typeof seed !== 'string') return null;
  if (gameId === 'knight-tour') {
    const sized = /^([5-8]):[a-h][1-8]$/.exec(seed);
    const key = sized ? `knight-tour-${sized[1]}` : /^[a-h][1-8]$/.test(seed) ? 'knight-tour-8' : null;
    return isBoardKey(key) ? key : null;
  }
  if (gameId === 'magic-square') {
    const key = `magic-square-${/^(\d+)(?::|$)/.exec(seed)?.[1]}`;
    return isBoardKey(key) ? key : null;
  }
  return null;
}

export function sizedBoard(game: RankedGame, size: number): BoardKey | null {
  const key = `${game}-${size}`;
  return isBoardKey(key) ? key : null;
}

export function boardGame(board: BoardKey): RankedGame {
  return board.startsWith('knight-tour') ? 'knight-tour' : 'magic-square';
}

export interface Mark {
  won: boolean;
  score: number | null;
  timeMs: number;
}

const MAX_TIME_MS = 24 * 60 * 60 * 1000;
const MAX_SCORE = 10_000;

export function markFrom(result: AnticheatResult | null | undefined): Mark | null {
  if (!result || typeof result !== 'object') return null;
  const won = result.won === true;
  const score = Number.isSafeInteger(result.score) && result.score! >= 0 && result.score! <= MAX_SCORE ? result.score! : null;
  const timeMs = result.timeMs;
  if (!Number.isSafeInteger(timeMs) || timeMs! < 0 || timeMs! > MAX_TIME_MS) return null;
  // Giving up before the first move leaves no mark: the start square already counts as one.
  if (!won && (score === null || timeMs === 0)) return null;
  return { won, score, timeMs: timeMs! };
}

export function compareMarks(a: Mark, b: Mark): number {
  if (a.won !== b.won) return a.won ? -1 : 1;
  const sa = a.score ?? -1;
  const sb = b.score ?? -1;
  if (sa !== sb) return sb - sa;
  return a.timeMs - b.timeMs;
}

export function isBetter(candidate: Mark, current: Mark | null | undefined): boolean {
  return !current || compareMarks(candidate, current) < 0;
}

export const BOARD_LABELS: Record<BoardKey, string> = {
  'knight-tour-5': 'Salto del caballo 5×5',
  'knight-tour-6': 'Salto del caballo 6×6',
  'knight-tour-7': 'Salto del caballo 7×7',
  'knight-tour-8': 'Salto del caballo 8×8',
  'magic-square-3': 'Cuadrado mágico 3×3',
  'magic-square-4': 'Cuadrado mágico 4×4',
};
