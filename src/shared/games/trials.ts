import { KNIGHT_TOUR_ID, isKnightJump, knightTargets, parseKnightMove, parseKnightSeed, parseSquare } from './knight-tour';
import { MAGIC_SQUARE_ID, isMagic, parseSquareMove, parseSquareSeed, type Grid } from './magic-square';

export type TrialGameId = typeof KNIGHT_TOUR_ID | typeof MAGIC_SQUARE_ID;
export const TRIAL_GAME_IDS: readonly TrialGameId[] = [KNIGHT_TOUR_ID, MAGIC_SQUARE_ID];

export type TrialBoard =
  | { game: typeof KNIGHT_TOUR_ID; size: number; path: number[] }
  | { game: typeof MAGIC_SQUARE_ID; size: number; cells: Grid; fixed: number[] };

export type TrialEnd = 'won' | 'stuck';
export type TrialMoveReason = 'bad-move' | 'occupied' | 'fixed-cell';
export type TrialMoveVerdict = { ok: true; board: TrialBoard; move: unknown } | { ok: false; reason: TrialMoveReason };

export function isTrialGame(game: unknown): game is TrialGameId {
  return TRIAL_GAME_IDS.includes(game as TrialGameId);
}

export function newTrialBoard(game: TrialGameId, seed: string): TrialBoard | null {
  if (game === KNIGHT_TOUR_ID) {
    const setup = parseKnightSeed(seed);
    return setup && { game, size: setup.size, path: [setup.start] };
  }
  const setup = parseSquareSeed(seed);
  if (!setup) return null;
  const fixed = setup.fixed.flatMap((value, cell) => (value === null ? [] : [cell]));
  return { game, size: setup.size, cells: setup.fixed, fixed };
}

export function applyTrialMove(board: TrialBoard, raw: unknown): TrialMoveVerdict {
  if (board.game === KNIGHT_TOUR_ID) {
    const move = parseKnightMove(raw, board.size);
    if (!move) return { ok: false, reason: 'bad-move' };
    const to = parseSquare(move.to, board.size) as number;
    const from = board.path.at(-1) as number;
    if (!isKnightJump(from, to, board.size)) return { ok: false, reason: 'bad-move' };
    if (board.path.includes(to)) return { ok: false, reason: 'occupied' };
    return { ok: true, move, board: { ...board, path: [...board.path, to] } };
  }
  const move = parseSquareMove(raw, board.size);
  if (!move) return { ok: false, reason: 'bad-move' };
  if (board.fixed.includes(move.cell)) return { ok: false, reason: 'fixed-cell' };
  const cells = board.cells.slice();
  cells[move.cell] = move.value;
  return { ok: true, move, board: { ...board, cells } };
}

export function trialEnd(board: TrialBoard): TrialEnd | null {
  if (board.game === KNIGHT_TOUR_ID) {
    if (board.path.length === board.size * board.size) return 'won';
    const last = board.path.at(-1) as number;
    return knightTargets(last, board.size, new Set(board.path)).length === 0 ? 'stuck' : null;
  }
  return isMagic(board.cells, board.size) ? 'won' : null;
}

export function trialProgress(board: TrialBoard): { done: number; total: number } {
  const total = board.size * board.size;
  if (board.game === KNIGHT_TOUR_ID) return { done: board.path.length, total };
  return { done: board.cells.filter((value) => value !== null).length, total };
}

// The anticheat compares `score` only for the knight's tour: squares visited, the start included.
export function trialScore(board: TrialBoard): number | undefined {
  return board.game === KNIGHT_TOUR_ID ? board.path.length : undefined;
}

// Compact move codes keep an attempt's log small enough to buffer in a WebSocket attachment.
export function encodeTrialMove(move: unknown): string {
  if (typeof move === 'object' && move !== null && 'to' in move) return String((move as { to: string }).to);
  const { cell, value } = move as { cell: number; value: number | null };
  return `${cell}=${value ?? ''}`;
}

export function decodeTrialMove(game: TrialGameId, code: string): unknown {
  if (game === KNIGHT_TOUR_ID) return { to: code };
  const [cell, value] = code.split('=');
  return { cell: Number(cell), value: value ? Number(value) : null };
}

export function replayTrial(game: TrialGameId, seed: string, codes: readonly string[]): TrialBoard | null {
  let board = newTrialBoard(game, seed);
  for (const code of codes) {
    if (!board) return null;
    const verdict = applyTrialMove(board, decodeTrialMove(game, code));
    board = verdict.ok ? verdict.board : null;
  }
  return board;
}
