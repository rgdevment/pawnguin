import { otherSeat, parseSquare, squareName, type Seat, type TwoPlayerOutcome } from './two-player';

export const GAME_ID = 'checkers';
export const SEATS = 2;

// The variant Mario reviews: 8×8, men capture backwards, flying kings, the longest capture is compulsory.
export const VARIANT = { menCaptureBackward: true, flyingKings: true, longestCapture: true } as const;
export const KINGS_ONLY_DRAW_PLIES = 50;
export const REPETITION_DRAW = 3;
export const MAX_PATH = 13;

export type CheckersReason = 'no-moves' | 'repetition' | 'kings-only';
export type CheckersOutcome = TwoPlayerOutcome<CheckersReason>;
export type CheckersRejectReason = 'game-over' | 'not-your-turn' | 'bad-move' | 'must-capture';

// `board` holds 64 characters, a1 first: '.' empty, 'r'/'R' red man/king (seat 0), 'n'/'N' black man/king (seat 1).
export interface CheckersState {
  board: string;
  turn: Seat;
  plies: number;
  kingPlies: number;
  history: string[];
  outcome: CheckersOutcome | null;
}

export type PublicCheckers = Omit<CheckersState, 'history'>;

export interface CheckersMove {
  path: number[];
  captures: number[];
}

export type RulesVerdict =
  | { ok: true; state: CheckersState; move: string; captures: number[] }
  | { ok: false; reason: CheckersRejectReason };

const DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];
const MOVE_PATTERN = /^[a-h][1-8](?:[-x][a-h][1-8]){1,12}$/i;

export function isDark(index: number): boolean {
  return ((index % 8) + Math.floor(index / 8)) % 2 === 0;
}

export function seatOf(piece: string): Seat | null {
  if (piece === 'r' || piece === 'R') return 0;
  if (piece === 'n' || piece === 'N') return 1;
  return null;
}

export function isKing(piece: string): boolean {
  return piece === 'R' || piece === 'N';
}

function forward(seat: Seat): number {
  return seat === 0 ? 1 : -1;
}

function at(file: number, rank: number): number {
  return file < 0 || file > 7 || rank < 0 || rank > 7 ? -1 : rank * 8 + file;
}

function positionKey(board: string, turn: Seat): string {
  return `${board}${turn}`;
}

export function initialBoard(): CheckersState {
  let board = '';
  for (let i = 0; i < 64; i++) {
    const rank = Math.floor(i / 8);
    board += !isDark(i) ? '.' : rank <= 2 ? 'r' : rank >= 5 ? 'n' : '.';
  }
  return { board, turn: 0, plies: 0, kingPlies: 0, history: [positionKey(board, 0)], outcome: null };
}

export function parseMove(raw: unknown): { path: number[] } | null {
  let squares: unknown[];
  if (typeof raw === 'string') {
    if (!MOVE_PATTERN.test(raw)) return null;
    squares = raw.split(/[-x]/i);
  } else if (typeof raw === 'object' && raw !== null && Array.isArray((raw as { path?: unknown }).path)) {
    squares = (raw as { path: unknown[] }).path;
  } else {
    return null;
  }
  if (squares.length < 2 || squares.length > MAX_PATH) return null;
  const path: number[] = [];
  for (const square of squares) {
    const index = typeof square === 'string' ? parseSquare(square) : null;
    if (index === null || !isDark(index)) return null;
    path.push(index);
  }
  return { path };
}

export function formatMove(move: CheckersMove): string {
  return move.path.map(squareName).join(move.captures.length > 0 ? 'x' : '-');
}

function captureSequences(board: string, from: number): CheckersMove[] {
  const piece = board[from]!;
  const seat = seatOf(piece)!;
  const king = isKing(piece);
  const cells = board.split('');
  cells[from] = '.';
  const found: CheckersMove[] = [];

  const opponentAt = (index: number, captured: readonly number[]): boolean =>
    index >= 0 && seatOf(cells[index]!) === otherSeat(seat) && !captured.includes(index);

  const extend = (square: number, path: number[], captured: number[]): void => {
    let extended = false;
    const file = square % 8;
    const rank = Math.floor(square / 8);
    for (const [df, dr] of DIRECTIONS) {
      if (king && VARIANT.flyingKings) {
        let distance = 1;
        let target = at(file + df, rank + dr);
        while (target >= 0 && cells[target] === '.') target = at(file + df * ++distance, rank + dr * distance);
        if (!opponentAt(target, captured)) continue;
        let landing = at(file + df * ++distance, rank + dr * distance);
        while (landing >= 0 && cells[landing] === '.') {
          extended = true;
          extend(landing, [...path, landing], [...captured, target]);
          landing = at(file + df * ++distance, rank + dr * distance);
        }
        continue;
      }
      if (!king && !VARIANT.menCaptureBackward && dr !== forward(seat)) continue;
      const target = at(file + df, rank + dr);
      const landing = at(file + 2 * df, rank + 2 * dr);
      if (opponentAt(target, captured) && landing >= 0 && cells[landing] === '.') {
        extended = true;
        extend(landing, [...path, landing], [...captured, target]);
      }
    }
    if (!extended && captured.length > 0) found.push({ path, captures: captured });
  };

  extend(from, [from], []);
  return found;
}

function quietMoves(board: string, from: number): CheckersMove[] {
  const piece = board[from]!;
  const seat = seatOf(piece)!;
  const king = isKing(piece);
  const file = from % 8;
  const rank = Math.floor(from / 8);
  const moves: CheckersMove[] = [];
  for (const [df, dr] of DIRECTIONS) {
    if (!king && dr !== forward(seat)) continue;
    let distance = 1;
    let to = at(file + df, rank + dr);
    while (to >= 0 && board[to] === '.') {
      moves.push({ path: [from, to], captures: [] });
      if (!king || !VARIANT.flyingKings) break;
      to = at(file + df * ++distance, rank + dr * distance);
    }
  }
  return moves;
}

export function legalMoves(board: string, turn: Seat): CheckersMove[] {
  const captures: CheckersMove[] = [];
  const quiet: CheckersMove[] = [];
  for (let from = 0; from < 64; from++) {
    if (seatOf(board[from]!) !== turn) continue;
    captures.push(...captureSequences(board, from));
    if (captures.length === 0) quiet.push(...quietMoves(board, from));
  }
  if (captures.length === 0) return quiet;
  if (!VARIANT.longestCapture) return captures;
  const longest = Math.max(...captures.map((move) => move.captures.length));
  return captures.filter((move) => move.captures.length === longest);
}

function samePath(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((square, i) => square === b[i]);
}

export function applyMove(state: CheckersState, seat: number, move: { path: number[] }): RulesVerdict {
  if (state.outcome) return { ok: false, reason: 'game-over' };
  if (seat !== state.turn) return { ok: false, reason: 'not-your-turn' };
  const legal = legalMoves(state.board, state.turn);
  const chosen = legal.find((candidate) => samePath(candidate.path, move.path));
  if (!chosen) {
    const mustCapture = legal.length > 0 && legal[0]!.captures.length > 0;
    return { ok: false, reason: mustCapture ? 'must-capture' : 'bad-move' };
  }

  const cells = state.board.split('');
  const from = chosen.path[0]!;
  const to = chosen.path.at(-1)!;
  const piece = cells[from]!;
  cells[from] = '.';
  for (const captured of chosen.captures) cells[captured] = '.';
  const lastRank = state.turn === 0 ? 7 : 0;
  cells[to] = !isKing(piece) && Math.floor(to / 8) === lastRank ? piece.toUpperCase() : piece;

  const board = cells.join('');
  const turn = otherSeat(state.turn);
  const irreversible = chosen.captures.length > 0 || !isKing(piece);
  const key = positionKey(board, turn);
  const history = irreversible ? [key] : [...state.history, key];
  const next: CheckersState = {
    board,
    turn,
    plies: state.plies + 1,
    kingPlies: irreversible ? 0 : state.kingPlies + 1,
    history,
    outcome: null,
  };
  next.outcome = outcomeOf(next);
  return { ok: true, state: next, move: formatMove(chosen), captures: chosen.captures };
}

export function outcomeOf(state: CheckersState): CheckersOutcome | null {
  if (legalMoves(state.board, state.turn).length === 0) return { kind: 'win', seat: otherSeat(state.turn), reason: 'no-moves' };
  const key = positionKey(state.board, state.turn);
  if (state.history.filter((seen) => seen === key).length >= REPETITION_DRAW) return { kind: 'draw', reason: 'repetition' };
  if (state.kingPlies >= KINGS_ONLY_DRAW_PLIES) return { kind: 'draw', reason: 'kings-only' };
  return null;
}

export function publicCheckers({ history: _history, ...rest }: CheckersState): PublicCheckers {
  return rest;
}

export function pieceCount(board: string, seat: Seat): number {
  let count = 0;
  for (const piece of board) if (seatOf(piece) === seat) count++;
  return count;
}
