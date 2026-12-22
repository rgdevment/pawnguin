import { describe, expect, it } from 'vitest';
import {
  KINGS_ONLY_DRAW_PLIES,
  VARIANT,
  applyMove,
  formatMove,
  initialBoard,
  legalMoves,
  outcomeOf,
  parseMove,
  pieceCount,
  publicCheckers,
  type CheckersState,
} from '../src/shared/games/checkers';
import { parseSquare, squareName, type Seat } from '../src/shared/games/two-player';

function sq(name: string): number {
  const index = parseSquare(name);
  if (index === null) throw new Error(`bad square ${name}`);
  return index;
}

function boardOf(pieces: Record<string, string>): string {
  const cells = Array<string>(64).fill('.');
  for (const [name, piece] of Object.entries(pieces)) cells[sq(name)] = piece;
  return cells.join('');
}

function stateOf(pieces: Record<string, string>, turn: Seat = 0, extra: Partial<CheckersState> = {}): CheckersState {
  const board = boardOf(pieces);
  return { board, turn, plies: 0, kingPlies: 0, history: [`${board}${turn}`], outcome: null, ...extra };
}

function path(...names: string[]): { path: number[] } {
  return { path: names.map(sq) };
}

function play(state: CheckersState, text: string): CheckersState {
  const move = parseMove(text);
  if (!move) throw new Error(`unparsable ${text}`);
  const verdict = applyMove(state, state.turn, move);
  if (!verdict.ok) throw new Error(`rejected ${text}: ${verdict.reason}`);
  return verdict.state;
}

function moveNames(state: CheckersState): string[] {
  return legalMoves(state.board, state.turn)
    .map(formatMove)
    .sort();
}

function perft(state: CheckersState, depth: number): number {
  const moves = legalMoves(state.board, state.turn);
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) {
    const verdict = applyMove(state, state.turn, move);
    if (!verdict.ok) throw new Error(`perft rejected ${formatMove(move)}`);
    nodes += perft(verdict.state, depth - 1);
  }
  return nodes;
}

describe('checkers variant', () => {
  it('is the Brazilian-style variant', () => {
    expect(VARIANT).toEqual({ menCaptureBackward: true, flyingKings: true, longestCapture: true });
    expect(KINGS_ONLY_DRAW_PLIES).toBe(50);
  });
});

describe('checkers initial position', () => {
  it('has 12 pieces per side on dark squares only', () => {
    const state = initialBoard();
    expect(state.board).toHaveLength(64);
    expect(pieceCount(state.board, 0)).toBe(12);
    expect(pieceCount(state.board, 1)).toBe(12);
    for (let i = 0; i < 64; i++) {
      const dark = ((i % 8) + Math.floor(i / 8)) % 2 === 0;
      if (!dark) expect(state.board[i], squareName(i)).toBe('.');
    }
    expect(state.board[sq('a1')]).toBe('r');
    expect(state.board[sq('h8')]).toBe('n');
    expect(state.board[sq('b2')]).toBe('r');
    expect(state.board[sq('a7')]).toBe('n');
    expect(state.turn).toBe(0);
    expect(state.outcome).toBeNull();
    expect(state.plies).toBe(0);
  });
  it('gives red 7 opening moves', () => {
    expect(moveNames(initialBoard())).toEqual(['a3-b4', 'c3-b4', 'c3-d4', 'e3-d4', 'e3-f4', 'g3-f4', 'g3-h4']);
  });
  it('matches the published perft numbers for depths 1-4', () => {
    const start = initialBoard();
    expect([1, 2, 3, 4].map((depth) => perft(start, depth))).toEqual([7, 49, 302, 1469]);
  });
});

describe('checkers parseMove', () => {
  it('parses quiet and capture strings', () => {
    expect(parseMove('c3-d4')).toEqual({ path: [sq('c3'), sq('d4')] });
    expect(parseMove('a1xe5xg7')).toEqual({ path: [sq('a1'), sq('e5'), sq('g7')] });
  });
  it('is case-insensitive and tolerant of mixed separators', () => {
    expect(parseMove('C3-D4')).toEqual({ path: [sq('c3'), sq('d4')] });
    expect(parseMove('c3xe5-g7')).toEqual({ path: [sq('c3'), sq('e5'), sq('g7')] });
  });
  it('parses the object form', () => {
    expect(parseMove({ path: ['c3', 'd4'] })).toEqual({ path: [sq('c3'), sq('d4')] });
  });
  it('rejects light squares', () => {
    expect(parseMove('a2-b3')).toBeNull();
    expect(parseMove('c3-c4')).toBeNull();
    expect(parseMove({ path: ['c3', 'd3'] })).toBeNull();
  });
  it('rejects bad syntax and bad types', () => {
    for (const bad of ['', 'c3', 'c3d4', 'c3-', '-d4', 'c3-d9', 'c3--d4', 'c3-d4 ', 'i1-h2', 'c3_d4']) {
      expect(parseMove(bad), JSON.stringify(bad)).toBeNull();
    }
    for (const bad of [null, undefined, 5, true, [], {}, { path: 'c3-d4' }, { path: [] }, { path: ['c3'] }, { path: [18, 27] }, { path: ['c3', 5] }]) {
      expect(parseMove(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it('allows up to 13 squares and rejects 14', () => {
    const squares = (n: number): string[] => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 'a1' : 'b2'));
    expect(parseMove(squares(13).join('x'))?.path).toHaveLength(13);
    expect(parseMove(squares(14).join('x'))).toBeNull();
    expect(parseMove({ path: squares(13) })?.path).toHaveLength(13);
    expect(parseMove({ path: squares(14) })).toBeNull();
  });
});

describe('checkers move generation', () => {
  it('lets men move forward only', () => {
    const red = stateOf({ e5: 'r', h2: 'n' });
    expect(moveNames(red)).toEqual(['e5-d6', 'e5-f6']);
    const black = stateOf({ e5: 'n', a1: 'r' }, 1);
    expect(moveNames(black)).toEqual(['e5-d4', 'e5-f4']);
  });
  it('rejects a backward man move', () => {
    const state = stateOf({ e5: 'r', h2: 'n' });
    expect(applyMove(state, 0, path('e5', 'd4'))).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('lets men capture backward', () => {
    const state = stateOf({ e5: 'r', d4: 'n', h8: 'n' });
    expect(moveNames(state)).toEqual(['e5xc3']);
    const next = play(state, 'e5xc3');
    expect(next.board[sq('c3')]).toBe('r');
    expect(next.board[sq('d4')]).toBe('.');
    expect(next.board[sq('e5')]).toBe('.');
  });
  it('lets a flying king slide any distance on its diagonal', () => {
    const state = stateOf({ a1: 'R', h2: 'n' });
    expect(moveNames(state)).toEqual(['a1-b2', 'a1-c3', 'a1-d4', 'a1-e5', 'a1-f6', 'a1-g7', 'a1-h8']);
  });
  it('stops a sliding king at the first piece', () => {
    const state = stateOf({ a1: 'R', d4: 'r', h2: 'n' });
    expect(legalMoves(state.board, 0).filter((m) => m.path[0] === sq('a1')).map(formatMove).sort()).toEqual(['a1-b2', 'a1-c3']);
  });
  it('lets a king capture from a distance and choose any landing square', () => {
    const state = stateOf({ a1: 'R', c3: 'n' });
    expect(moveNames(state)).toEqual(['a1xd4', 'a1xe5', 'a1xf6', 'a1xg7', 'a1xh8']);
    const next = play(state, 'a1xe5');
    expect(next.board[sq('e5')]).toBe('R');
    expect(next.board[sq('c3')]).toBe('.');
    expect(next.board[sq('a1')]).toBe('.');
    expect(next.outcome).toEqual({ kind: 'win', seat: 0, reason: 'no-moves' });
  });
  it('does not let a king jump two adjacent pieces or its own', () => {
    expect(legalMoves(boardOf({ a1: 'R', c3: 'n', d4: 'n', h2: 'n' }), 0).filter((m) => m.captures.length > 0)).toEqual([]);
    expect(legalMoves(boardOf({ a1: 'R', c3: 'r', d4: 'n', h2: 'n' }), 0).filter((m) => m.path[0] === sq('a1') && m.captures.length > 0)).toEqual([]);
  });
  it('continues a king capture along a different line and offers every landing', () => {
    const state = stateOf({ a1: 'R', c3: 'n', e3: 'n' });
    expect(moveNames(state)).toEqual(['a1xd4xf2', 'a1xd4xg1']);
    const next = play(state, 'a1xd4xg1');
    expect(next.board[sq('g1')]).toBe('R');
    expect(pieceCount(next.board, 1)).toBe(0);
  });
  it('forces a king to land where it can keep capturing', () => {
    const state = stateOf({ a1: 'R', c3: 'n', f2: 'n' });
    expect(legalMoves(state.board, 0)).toEqual([{ path: [sq('a1'), sq('d4'), sq('g1')], captures: [sq('c3'), sq('f2')] }]);
    expect(formatMove(legalMoves(state.board, 0)[0]!)).toBe('a1xd4xg1');
  });
});

describe('checkers compulsory capture', () => {
  it('rejects a quiet move while a capture exists', () => {
    const state = stateOf({ c3: 'r', g1: 'r', d4: 'n', h8: 'n' });
    expect(applyMove(state, 0, path('c3', 'b4'))).toEqual({ ok: false, reason: 'must-capture' });
    expect(applyMove(state, 0, path('g1', 'h2'))).toEqual({ ok: false, reason: 'must-capture' });
    const next = applyMove(state, 0, path('c3', 'e5'));
    expect(next.ok).toBe(true);
  });
  it('requires the sequence with the most captures', () => {
    const state = stateOf({ a1: 'r', b2: 'n', e3: 'r', f4: 'n', f6: 'n' });
    expect(moveNames(state)).toEqual(['e3xg5xe7']);
    expect(applyMove(state, 0, path('a1', 'c3'))).toEqual({ ok: false, reason: 'must-capture' });
    expect(applyMove(state, 0, path('e3', 'g5'))).toEqual({ ok: false, reason: 'must-capture' });
    const verdict = applyMove(state, 0, path('e3', 'g5', 'e7'));
    expect(verdict.ok && verdict.move).toBe('e3xg5xe7');
    expect(verdict.ok && verdict.captures).toEqual([sq('f4'), sq('f6')]);
  });
  it('allows any of several equally long captures', () => {
    const state = stateOf({ c3: 'r', g3: 'r', d4: 'n', f2: 'n' });
    expect(moveNames(state)).toEqual(['c3xe5', 'g3xe1']);
  });
  it('applies to the black side too', () => {
    const state = stateOf({ d6: 'n', c5: 'r', h2: 'r' }, 1);
    expect(applyMove(state, 1, path('d6', 'e5'))).toEqual({ ok: false, reason: 'must-capture' });
    expect(moveNames(state)).toEqual(['d6xb4']);
  });
  it('reports bad-move when there is no capture and the move is simply illegal', () => {
    const state = stateOf({ c3: 'r', h8: 'n' });
    expect(applyMove(state, 0, path('c3', 'e5'))).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyMove(state, 0, path('c3', 'c3'))).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyMove(state, 0, path('a1', 'b2'))).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyMove(state, 0, path('h8', 'g7'))).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('treats captured pieces as obstacles until the sequence ends and never jumps one twice', () => {
    // A man circling c1-e3-c5-a3-c1 captures four pieces, in either direction, and cannot take a fifth.
    const state = stateOf({ c1: 'r', d2: 'n', d4: 'n', b4: 'n', b2: 'n', h8: 'n' });
    const moves = legalMoves(state.board, 0);
    expect(moves.map(formatMove).sort()).toEqual(['c1xa3xc5xe3xc1', 'c1xe3xc5xa3xc1']);
    for (const move of moves) {
      expect(move.captures).toHaveLength(4);
      expect(new Set(move.captures).size).toBe(4);
      expect(move.path.at(-1)).toBe(sq('c1'));
    }
    const next = play(state, 'c1xe3xc5xa3xc1');
    expect(next.board[sq('c1')]).toBe('r');
    expect(pieceCount(next.board, 1)).toBe(1);
  });
  it('never repeats a captured piece in any king capture', () => {
    const board = boardOf({ c1: 'R', d2: 'n', d4: 'n', b4: 'n', b2: 'n', f6: 'n', h8: 'n' });
    const moves = legalMoves(board, 0);
    expect(moves.length).toBeGreaterThan(0);
    for (const move of moves) expect(new Set(move.captures).size).toBe(move.captures.length);
  });
});

describe('checkers promotion', () => {
  it('crowns a red man that ends its move on rank 8', () => {
    const next = play(stateOf({ g7: 'r', a7: 'n' }), 'g7-h8');
    expect(next.board[sq('h8')]).toBe('R');
  });
  it('crowns a black man that ends its move on rank 1', () => {
    const next = play(stateOf({ b2: 'n', h8: 'r' }, 1), 'b2-a1');
    expect(next.board[sq('a1')]).toBe('N');
  });
  it('crowns a man that ends a capture on the last rank', () => {
    const next = play(stateOf({ d6: 'r', e7: 'n', a1: 'n' }), 'd6xf8');
    expect(next.board[sq('f8')]).toBe('R');
  });
  it('keeps a man a man when it passes the last rank mid-capture', () => {
    const state = stateOf({ d6: 'r', e7: 'n', g7: 'n', a1: 'n' });
    expect(moveNames(state)).toEqual(['d6xf8xh6']);
    const next = play(state, 'd6xf8xh6');
    expect(next.board[sq('h6')]).toBe('r');
    expect(next.board[sq('f8')]).toBe('.');
  });
  it('does not change an existing king', () => {
    const next = play(stateOf({ g7: 'R', a7: 'n' }), 'g7-h8');
    expect(next.board[sq('h8')]).toBe('R');
  });
  it('lets a freshly crowned king move like a king on the next turn', () => {
    const next = play(stateOf({ g7: 'r', a7: 'n' }), 'g7-h8');
    const afterBlack = play(next, 'a7-b6');
    expect(moveNames(afterBlack).filter((m) => m.startsWith('h8'))).toEqual(['h8-a1', 'h8-b2', 'h8-c3', 'h8-d4', 'h8-e5', 'h8-f6', 'h8-g7']);
  });
});

describe('checkers game end', () => {
  it('wins when the opponent has no pieces left', () => {
    const next = play(stateOf({ c3: 'r', d4: 'n' }), 'c3xe5');
    expect(next.outcome).toEqual({ kind: 'win', seat: 0, reason: 'no-moves' });
    expect(outcomeOf(next)).toEqual({ kind: 'win', seat: 0, reason: 'no-moves' });
  });
  it('wins when the opponent is blocked', () => {
    const state = stateOf({ g1: 'r', a3: 'r', h2: 'n' });
    const next = play(state, 'a3-b4');
    expect(next.outcome).toEqual({ kind: 'win', seat: 0, reason: 'no-moves' });
  });
  it('lets black win when red cannot move', () => {
    const state = stateOf({ h2: 'n', a7: 'n', g1: 'r' }, 1);
    const next = play(state, 'a7-b6');
    expect(next.outcome).toBeNull();
    const blocked = stateOf({ a1: 'r', b2: 'n', c3: 'n', h8: 'n' }, 1);
    const done = play(blocked, 'h8-g7');
    expect(done.outcome).toEqual({ kind: 'win', seat: 1, reason: 'no-moves' });
  });
  it('rejects moves after the game is over, before checking turn or legality', () => {
    const over = play(stateOf({ c3: 'r', d4: 'n' }), 'c3xe5');
    expect(applyMove(over, 1, path('a1', 'b2'))).toEqual({ ok: false, reason: 'game-over' });
    expect(applyMove(over, 0, path('e5', 'f6'))).toEqual({ ok: false, reason: 'game-over' });
  });
  it('rejects the wrong seat', () => {
    expect(applyMove(initialBoard(), 1, path('b6', 'a5'))).toEqual({ ok: false, reason: 'not-your-turn' });
    expect(applyMove(initialBoard(), 2, path('c3', 'd4'))).toEqual({ ok: false, reason: 'not-your-turn' });
  });
  it('draws on the third occurrence of a position, not before', () => {
    let state = stateOf({ a1: 'R', h2: 'N' });
    const cycle = ['a1-b2', 'h2-g1', 'b2-a1', 'g1-h2'];
    const outcomes: (string | null)[] = [];
    for (let round = 0; round < 2; round++) {
      for (const text of cycle) {
        state = play(state, text);
        outcomes.push(state.outcome ? state.outcome.reason : null);
      }
    }
    expect(outcomes.slice(0, 7)).toEqual(Array(7).fill(null));
    expect(outcomes[7]).toBe('repetition');
    expect(state.outcome).toEqual({ kind: 'draw', reason: 'repetition' });
    expect(applyMove(state, state.turn, path('a1', 'b2'))).toEqual({ ok: false, reason: 'game-over' });
  });
  it('counts side to move as part of the position', () => {
    const board = boardOf({ a1: 'R', h2: 'N' });
    const state: CheckersState = { board, turn: 0, plies: 0, kingPlies: 0, history: [`${board}1`, `${board}1`, `${board}0`], outcome: null };
    expect(outcomeOf(state)).toBeNull();
  });
  it('draws after 50 plies of king moves without captures', () => {
    const almost = stateOf({ a1: 'R', h2: 'N' }, 0, { kingPlies: 49 });
    expect(outcomeOf(almost)).toBeNull();
    const next = play(almost, 'a1-b2');
    expect(next.kingPlies).toBe(50);
    expect(next.outcome).toEqual({ kind: 'draw', reason: 'kings-only' });
    const earlier = play(stateOf({ a1: 'R', h2: 'N' }, 0, { kingPlies: 48 }), 'a1-b2');
    expect(earlier.kingPlies).toBe(49);
    expect(earlier.outcome).toBeNull();
  });
  it('resets the king-only counter on a man move or a capture', () => {
    const man = play(stateOf({ a1: 'R', h2: 'N', c3: 'r' }, 0, { kingPlies: 49 }), 'c3-d4');
    expect(man.kingPlies).toBe(0);
    expect(man.outcome).toBeNull();
    expect(man.history).toHaveLength(1);
    const capture = play(stateOf({ a1: 'R', c3: 'n', h2: 'N' }, 0, { kingPlies: 49 }), 'a1xd4');
    expect(capture.kingPlies).toBe(0);
    expect(capture.history).toHaveLength(1);
  });
  it('counts plies and clears repetition history on irreversible moves', () => {
    let state = initialBoard();
    state = play(state, 'c3-d4');
    expect(state.plies).toBe(1);
    expect(state.turn).toBe(1);
    expect(state.history).toHaveLength(1);
  });
});

describe('checkers move strings and state', () => {
  it('formats quiet moves with - and captures with x', () => {
    expect(formatMove({ path: [sq('c3'), sq('d4')], captures: [] })).toBe('c3-d4');
    expect(formatMove({ path: [sq('a1'), sq('e5'), sq('g7')], captures: [sq('c3'), sq('f6')] })).toBe('a1xe5xg7');
  });
  it('returns the canonical string and the captured squares', () => {
    const verdict = applyMove(stateOf({ a1: 'R', c3: 'n', h2: 'N' }), 0, parseMove('A1XD4')!);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.move).toBe('a1xd4');
      expect(verdict.captures).toEqual([sq('c3')]);
    }
    const quiet = applyMove(initialBoard(), 0, parseMove('C3-D4')!);
    expect(quiet.ok && quiet.move).toBe('c3-d4');
    expect(quiet.ok && quiet.captures).toEqual([]);
  });
  it('does not mutate the input state, including on rejections', () => {
    const state = stateOf({ c3: 'r', d4: 'n', h8: 'n' });
    const before = JSON.stringify(state);
    applyMove(state, 0, path('c3', 'b4'));
    applyMove(state, 1, path('d4', 'c3'));
    applyMove(state, 0, path('c3', 'e5'));
    expect(JSON.stringify(state)).toBe(before);
  });
  it('drops history from the public view and keeps the rest', () => {
    const state = initialBoard();
    const view = publicCheckers(state);
    expect('history' in view).toBe(false);
    expect(view).toEqual({ board: state.board, turn: 0, plies: 0, kingPlies: 0, outcome: null });
  });
  it('keeps the state plain JSON', () => {
    let state = initialBoard();
    for (const text of ['c3-d4', 'b6-a5', 'd4-c5']) {
      state = play(state, text);
      expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    }
    const ended = play(stateOf({ c3: 'r', d4: 'n' }), 'c3xe5');
    expect(JSON.parse(JSON.stringify(ended))).toEqual(ended);
  });
  it('counts pieces per seat', () => {
    const board = boardOf({ a1: 'r', b2: 'R', c3: 'n', d4: 'N', e5: 'N' });
    expect(pieceCount(board, 0)).toBe(2);
    expect(pieceCount(board, 1)).toBe(3);
  });
});
