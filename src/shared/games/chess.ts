import { otherSeat, parseSquare, squareName, type Seat, type TwoPlayerOutcome } from './two-player';

export const GAME_ID = 'chess';
export const SEATS = 2;
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
export const FIFTY_MOVE_PLIES = 100;
export const REPETITION_DRAW = 3;

export type ChessReason = 'checkmate' | 'stalemate' | 'repetition' | 'fifty-moves' | 'insufficient-material';
export type ChessOutcome = TwoPlayerOutcome<ChessReason>;
export type ChessRejectReason = 'game-over' | 'not-your-turn' | 'bad-move';
export type Promotion = 'q' | 'r' | 'b' | 'n';

// `board` holds 64 characters, a1 first: '.' empty, PNBRQK white (seat 0), pnbrqk black (seat 1).
export interface Position {
  board: string;
  turn: Seat;
  castling: string;
  ep: number | null;
  halfmove: number;
  fullmove: number;
}

export interface ChessState extends Position {
  check: boolean;
  last: string | null;
  history: string[];
  outcome: ChessOutcome | null;
}

export type PublicChess = Omit<ChessState, 'history'>;

export interface ChessMove {
  from: number;
  to: number;
  promotion?: Promotion;
}

export type RulesVerdict = { ok: true; state: ChessState; move: string; san: string } | { ok: false; reason: ChessRejectReason };

interface Pos {
  cells: string[];
  turn: Seat;
  castling: number;
  ep: number | null;
  halfmove: number;
  fullmove: number;
}

const WHITE_SHORT = 1;
const WHITE_LONG = 2;
const BLACK_SHORT = 4;
const BLACK_LONG = 8;
const CASTLING_LETTERS: readonly [number, string][] = [
  [WHITE_SHORT, 'K'],
  [WHITE_LONG, 'Q'],
  [BLACK_SHORT, 'k'],
  [BLACK_LONG, 'q'],
];
const ROOK_HOMES: readonly [number, number][] = [
  [7, WHITE_SHORT],
  [0, WHITE_LONG],
  [63, BLACK_SHORT],
  [56, BLACK_LONG],
];

type Step = readonly [number, number];
const KNIGHT_STEPS: readonly Step[] = [
  [1, 2],
  [2, 1],
  [-1, 2],
  [-2, 1],
  [1, -2],
  [2, -1],
  [-1, -2],
  [-2, -1],
];
const ROOK_STEPS: readonly Step[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const BISHOP_STEPS: readonly Step[] = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
];
const KING_STEPS: readonly Step[] = [...ROOK_STEPS, ...BISHOP_STEPS];
const PROMOTIONS: readonly Promotion[] = ['q', 'r', 'b', 'n'];
const SPANISH_LETTERS: Record<string, string> = { k: 'R', q: 'D', r: 'T', b: 'A', n: 'C' };
const UCI_PATTERN = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

export function colorOf(piece: string): Seat | null {
  if (piece === '.') return null;
  return piece === piece.toUpperCase() ? 0 : 1;
}

function at(file: number, rank: number): number {
  return file < 0 || file > 7 || rank < 0 || rank > 7 ? -1 : rank * 8 + file;
}

function own(piece: string, seat: Seat): string {
  return seat === 0 ? piece.toUpperCase() : piece.toLowerCase();
}

export function isAttacked(cells: readonly string[], square: number, by: Seat): boolean {
  const file = square % 8;
  const rank = Math.floor(square / 8);
  const pawnRank = by === 0 ? rank - 1 : rank + 1;
  const pawn = own('p', by);
  if (cells[at(file - 1, pawnRank)] === pawn || cells[at(file + 1, pawnRank)] === pawn) return true;
  const knight = own('n', by);
  for (const [df, dr] of KNIGHT_STEPS) if (cells[at(file + df, rank + dr)] === knight) return true;
  const king = own('k', by);
  for (const [df, dr] of KING_STEPS) if (cells[at(file + df, rank + dr)] === king) return true;
  const queen = own('q', by);
  const slide = (steps: readonly Step[], piece: string): boolean => {
    for (const [df, dr] of steps) {
      let distance = 1;
      let target = at(file + df, rank + dr);
      while (target >= 0 && cells[target] === '.') target = at(file + df * ++distance, rank + dr * distance);
      if (target >= 0 && (cells[target] === piece || cells[target] === queen)) return true;
    }
    return false;
  };
  return slide(ROOK_STEPS, own('r', by)) || slide(BISHOP_STEPS, own('b', by));
}

function kingSquare(cells: readonly string[], seat: Seat): number {
  return cells.indexOf(own('k', seat));
}

function inCheck(pos: Pos): boolean {
  const king = kingSquare(pos.cells, pos.turn);
  return king >= 0 && isAttacked(pos.cells, king, otherSeat(pos.turn));
}

function pseudoMoves(pos: Pos): ChessMove[] {
  const { cells, turn } = pos;
  const enemy = otherSeat(turn);
  const moves: ChessMove[] = [];
  const add = (from: number, to: number): void => {
    if (cells[from]!.toLowerCase() === 'p' && (to < 8 || to >= 56)) {
      for (const promotion of PROMOTIONS) moves.push({ from, to, promotion });
    } else {
      moves.push({ from, to });
    }
  };
  for (let from = 0; from < 64; from++) {
    const piece = cells[from]!;
    if (colorOf(piece) !== turn) continue;
    const file = from % 8;
    const rank = Math.floor(from / 8);
    const kind = piece.toLowerCase();
    if (kind === 'p') {
      const dir = turn === 0 ? 1 : -1;
      const one = at(file, rank + dir);
      if (one >= 0 && cells[one] === '.') {
        add(from, one);
        const two = at(file, rank + 2 * dir);
        if (rank === (turn === 0 ? 1 : 6) && cells[two] === '.') add(from, two);
      }
      for (const df of [-1, 1]) {
        const target = at(file + df, rank + dir);
        if (target < 0) continue;
        if (colorOf(cells[target]!) === enemy || target === pos.ep) add(from, target);
      }
      continue;
    }
    const steps = kind === 'n' ? KNIGHT_STEPS : kind === 'b' ? BISHOP_STEPS : kind === 'r' ? ROOK_STEPS : KING_STEPS;
    const slides = kind === 'b' || kind === 'r' || kind === 'q';
    for (const [df, dr] of steps) {
      let distance = 1;
      let target = at(file + df, rank + dr);
      while (target >= 0) {
        const occupant = colorOf(cells[target]!);
        if (occupant === turn) break;
        moves.push({ from, to: target });
        if (occupant !== null || !slides) break;
        target = at(file + df * ++distance, rank + dr * distance);
      }
    }
    if (kind === 'k') addCastling(pos, from, moves);
  }
  return moves;
}

function addCastling(pos: Pos, from: number, moves: ChessMove[]): void {
  const { cells, turn, castling } = pos;
  const home = turn === 0 ? 4 : 60;
  if (from !== home) return;
  const enemy = otherSeat(turn);
  const rook = own('r', turn);
  const short = turn === 0 ? WHITE_SHORT : BLACK_SHORT;
  const long = turn === 0 ? WHITE_LONG : BLACK_LONG;
  if (isAttacked(cells, home, enemy)) return;
  if (
    castling & short &&
    cells[home + 3] === rook &&
    cells[home + 1] === '.' &&
    cells[home + 2] === '.' &&
    !isAttacked(cells, home + 1, enemy) &&
    !isAttacked(cells, home + 2, enemy)
  ) {
    moves.push({ from: home, to: home + 2 });
  }
  if (
    castling & long &&
    cells[home - 4] === rook &&
    cells[home - 1] === '.' &&
    cells[home - 2] === '.' &&
    cells[home - 3] === '.' &&
    !isAttacked(cells, home - 1, enemy) &&
    !isAttacked(cells, home - 2, enemy)
  ) {
    moves.push({ from: home, to: home - 2 });
  }
}

function make(pos: Pos, move: ChessMove): Pos {
  const cells = pos.cells.slice();
  const piece = cells[move.from]!;
  const kind = piece.toLowerCase();
  const captured = cells[move.to]!;
  let castling = pos.castling;
  let ep: number | null = null;

  cells[move.from] = '.';
  cells[move.to] = move.promotion ? own(move.promotion, pos.turn) : piece;
  if (kind === 'p' && move.to === pos.ep) cells[move.to + (pos.turn === 0 ? -8 : 8)] = '.';
  if (kind === 'p' && Math.abs(move.to - move.from) === 16) ep = (move.from + move.to) / 2;
  if (kind === 'k') {
    castling &= pos.turn === 0 ? ~(WHITE_SHORT | WHITE_LONG) : ~(BLACK_SHORT | BLACK_LONG);
    if (move.to - move.from === 2) {
      cells[move.from + 1] = cells[move.from + 3]!;
      cells[move.from + 3] = '.';
    } else if (move.from - move.to === 2) {
      cells[move.from - 1] = cells[move.from - 4]!;
      cells[move.from - 4] = '.';
    }
  }
  for (const [square, right] of ROOK_HOMES) if (move.from === square || move.to === square) castling &= ~right;

  return {
    cells,
    turn: otherSeat(pos.turn),
    castling,
    ep,
    halfmove: kind === 'p' || captured !== '.' ? 0 : pos.halfmove + 1,
    fullmove: pos.turn === 1 ? pos.fullmove + 1 : pos.fullmove,
  };
}

function legal(pos: Pos): ChessMove[] {
  return pseudoMoves(pos).filter((move) => {
    const next = make(pos, move);
    const king = kingSquare(next.cells, pos.turn);
    return king >= 0 && !isAttacked(next.cells, king, next.turn);
  });
}

function toPos(position: Position): Pos {
  let castling = 0;
  for (const [bit, letter] of CASTLING_LETTERS) if (position.castling.includes(letter)) castling |= bit;
  return {
    cells: position.board.split(''),
    turn: position.turn,
    castling,
    ep: position.ep,
    halfmove: position.halfmove,
    fullmove: position.fullmove,
  };
}

function fromPos(pos: Pos): Position {
  const castling = CASTLING_LETTERS.filter(([bit]) => pos.castling & bit)
    .map(([, letter]) => letter)
    .join('');
  return { board: pos.cells.join(''), turn: pos.turn, castling, ep: pos.ep, halfmove: pos.halfmove, fullmove: pos.fullmove };
}

export function legalMoves(position: Position): ChessMove[] {
  return legal(toPos(position));
}

export function perft(position: Position, depth: number): number {
  const walk = (pos: Pos, left: number): number => {
    const moves = legal(pos);
    if (left === 1) return moves.length;
    let nodes = 0;
    for (const move of moves) nodes += walk(make(pos, move), left - 1);
    return nodes;
  };
  return depth <= 0 ? 1 : walk(toPos(position), depth);
}

function validPassant(cells: readonly string[], ep: number, turn: Seat): boolean {
  const rank = Math.floor(ep / 8);
  const pusher = turn === 0 ? ep - 8 : ep + 8;
  return rank === (turn === 0 ? 5 : 2) && cells[ep] === '.' && cells[pusher] === own('p', otherSeat(turn));
}

export function parseFen(fen: string): Position | null {
  const [placement, side, rights, passant, half, full] = fen.trim().split(/\s+/);
  if (!placement || !side || !rights || !passant) return null;
  const rows = placement.split('/');
  if (rows.length !== 8) return null;
  const cells: string[] = Array<string>(64).fill('.');
  for (let r = 0; r < 8; r++) {
    let file = 0;
    for (const ch of rows[r]!) {
      if (/[1-8]/.test(ch)) file += Number(ch);
      else if (/[pnbrqk]/i.test(ch) && file < 8) cells[(7 - r) * 8 + file++] = ch;
      else return null;
    }
    if (file !== 8) return null;
  }
  if (cells.filter((c) => c === 'K').length !== 1 || cells.filter((c) => c === 'k').length !== 1) return null;
  if (side !== 'w' && side !== 'b') return null;
  if (!/^(-|K?Q?k?q?)$/.test(rights)) return null;
  const ep = passant === '-' ? null : parseSquare(passant);
  if (passant !== '-' && (ep === null || !validPassant(cells, ep, side === 'w' ? 0 : 1))) return null;
  const halfmove = Number(half ?? 0);
  const fullmove = Number(full ?? 1);
  if (!Number.isInteger(halfmove) || halfmove < 0 || !Number.isInteger(fullmove) || fullmove < 1) return null;
  return { board: cells.join(''), turn: side === 'w' ? 0 : 1, castling: rights === '-' ? '' : rights, ep, halfmove, fullmove };
}

export function toFen(position: Position): string {
  const rows: string[] = [];
  for (let r = 7; r >= 0; r--) {
    let row = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const piece = position.board[r * 8 + f]!;
      if (piece === '.') {
        empty++;
        continue;
      }
      if (empty) row += String(empty);
      empty = 0;
      row += piece;
    }
    rows.push(empty ? row + String(empty) : row);
  }
  const ep = position.ep === null ? '-' : squareName(position.ep);
  return `${rows.join('/')} ${position.turn === 0 ? 'w' : 'b'} ${position.castling || '-'} ${ep} ${position.halfmove} ${position.fullmove}`;
}

function repetitionKey(pos: Pos, moves: readonly ChessMove[]): string {
  const ep = pos.ep;
  const capturable = ep !== null && moves.some((m) => m.to === ep && pos.cells[m.from]!.toLowerCase() === 'p');
  return `${pos.cells.join('')}${pos.turn}${pos.castling}${capturable ? ep : ''}`;
}

export function hasMoreThanKing(board: string, seat: Seat): boolean {
  return Array.from(board).some((piece) => colorOf(piece) === seat && piece.toLowerCase() !== 'k');
}

export function insufficientMaterial(board: string): boolean {
  const minors: { kind: string; square: number }[] = [];
  for (let square = 0; square < 64; square++) {
    const kind = board[square]!.toLowerCase();
    if (kind === '.' || kind === 'k') continue;
    if (kind !== 'b' && kind !== 'n') return false;
    minors.push({ kind, square });
  }
  if (minors.length <= 1) return true;
  if (minors.some((m) => m.kind === 'n')) return false;
  const shade = (square: number): number => ((square % 8) + Math.floor(square / 8)) % 2;
  return minors.every((m) => shade(m.square) === shade(minors[0]!.square));
}

function stateOf(pos: Pos, history: readonly string[], last: string | null, irreversible: boolean): ChessState {
  const moves = legal(pos);
  const key = repetitionKey(pos, moves);
  const nextHistory = irreversible ? [key] : [...history, key];
  const check = inCheck(pos);
  let outcome: ChessOutcome | null = null;
  if (moves.length === 0) {
    outcome = check ? { kind: 'win', seat: otherSeat(pos.turn), reason: 'checkmate' } : { kind: 'draw', reason: 'stalemate' };
  } else if (insufficientMaterial(pos.cells.join(''))) {
    outcome = { kind: 'draw', reason: 'insufficient-material' };
  } else if (pos.halfmove >= FIFTY_MOVE_PLIES) {
    outcome = { kind: 'draw', reason: 'fifty-moves' };
  } else if (nextHistory.filter((seen) => seen === key).length >= REPETITION_DRAW) {
    outcome = { kind: 'draw', reason: 'repetition' };
  }
  return { ...fromPos(pos), check, last, history: nextHistory, outcome };
}

export function stateFromFen(fen: string): ChessState | null {
  const position = parseFen(fen);
  return position && stateOf(toPos(position), [], null, true);
}

export function initialBoard(): ChessState {
  return stateFromFen(START_FEN)!;
}

export function parseMove(raw: unknown): ChessMove | null {
  let text: string;
  if (typeof raw === 'string') {
    text = raw.toLowerCase();
  } else if (typeof raw === 'object' && raw !== null) {
    const { from, to, promotion } = raw as Record<string, unknown>;
    if (typeof from !== 'string' || typeof to !== 'string') return null;
    if (promotion !== undefined && typeof promotion !== 'string') return null;
    text = `${from}${to}${promotion ?? ''}`.toLowerCase();
  } else {
    return null;
  }
  const match = UCI_PATTERN.exec(text);
  if (!match) return null;
  const from = parseSquare(match[1]!)!;
  const to = parseSquare(match[2]!)!;
  if (from === to) return null;
  return match[3] ? { from, to, promotion: match[3] as Promotion } : { from, to };
}

export function formatMove(move: ChessMove): string {
  return `${squareName(move.from)}${squareName(move.to)}${move.promotion ?? ''}`;
}

function sameMove(a: ChessMove, b: ChessMove): boolean {
  return a.from === b.from && a.to === b.to && a.promotion === b.promotion;
}

export function sanOf(position: Position, move: ChessMove): string {
  const pos = toPos(position);
  const moves = legal(pos);
  const piece = pos.cells[move.from]!;
  const kind = piece.toLowerCase();
  const next = make(pos, move);
  const nextMoves = legal(next);
  const suffix = inCheck(next) ? (nextMoves.length === 0 ? '#' : '+') : '';
  if (kind === 'k' && Math.abs(move.to - move.from) === 2) return `${move.to > move.from ? 'O-O' : 'O-O-O'}${suffix}`;
  const capture = pos.cells[move.to] !== '.' || (kind === 'p' && move.to === pos.ep);
  const target = squareName(move.to);
  if (kind === 'p') {
    const promotion = move.promotion ? `=${SPANISH_LETTERS[move.promotion]}` : '';
    return `${capture ? `${squareName(move.from)[0]}x` : ''}${target}${promotion}${suffix}`;
  }
  const rivals = moves.filter((m) => m.to === move.to && m.from !== move.from && pos.cells[m.from] === piece);
  let disambiguation = '';
  if (rivals.length > 0) {
    const name = squareName(move.from);
    const sameFile = rivals.some((m) => m.from % 8 === move.from % 8);
    const sameRank = rivals.some((m) => Math.floor(m.from / 8) === Math.floor(move.from / 8));
    disambiguation = !sameFile ? name[0]! : !sameRank ? name[1]! : name;
  }
  return `${SPANISH_LETTERS[kind]}${disambiguation}${capture ? 'x' : ''}${target}${suffix}`;
}

export function applyMove(state: ChessState, seat: number, move: ChessMove): RulesVerdict {
  if (state.outcome) return { ok: false, reason: 'game-over' };
  if (seat !== state.turn) return { ok: false, reason: 'not-your-turn' };
  const pos = toPos(state);
  const chosen = legal(pos).find((candidate) => sameMove(candidate, move));
  if (!chosen) return { ok: false, reason: 'bad-move' };
  const san = sanOf(state, chosen);
  const next = make(pos, chosen);
  const canonical = formatMove(chosen);
  return { ok: true, state: stateOf(next, state.history, canonical, next.halfmove === 0), move: canonical, san };
}

export function publicChess({ history: _history, ...rest }: ChessState): PublicChess {
  return rest;
}
