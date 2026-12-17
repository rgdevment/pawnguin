import { describe, expect, it } from 'vitest';
import {
  KNIGHT_TOUR_ID,
  canStartTour,
  formatKnightSeed,
  isKnightJump,
  knightTargets,
  parseKnightMove,
  parseKnightSeed,
  parseSquare,
  squareName,
} from '../src/shared/games/knight-tour';
import { MAGIC_SQUARE_ID, formatSquareSeed, isMagic, lines, magicSum, parseSquareMove, parseSquareSeed } from '../src/shared/games/magic-square';
import { applyTrialMove, newTrialBoard, trialEnd, trialProgress, trialScore, type TrialBoard } from '../src/shared/games/trials';
import { loShuSymmetries, magicSquares, randomKnightSeed, randomSquareSeed, randomTrialSeed } from '../src/server/games/seeds';
import { parseClientMessage } from '../src/shared/protocol';
import { randomInt } from '../src/server/random';
import { knightTour, squareSolution, stuckPath } from './solvers';

const sq = (name: string, size = 8) => parseSquare(name, size) as number;

describe('knight seeds', () => {
  it('parses and formats the default and sized forms', () => {
    expect(parseKnightSeed('e4')).toEqual({ size: 8, start: sq('e4') });
    expect(parseKnightSeed('6:c3')).toEqual({ size: 6, start: sq('c3', 6) });
    expect(parseKnightSeed('5:e5')).toEqual({ size: 5, start: 24 });
    expect(formatKnightSeed({ size: 8, start: sq('e4') })).toBe('e4');
    expect(formatKnightSeed({ size: 6, start: sq('c3', 6) })).toBe('6:c3');
  });
  it('ignores case', () => {
    expect(parseKnightSeed('E4')).toEqual(parseKnightSeed('e4'));
    expect(parseKnightSeed('6:C3')).toEqual(parseKnightSeed('6:c3'));
  });
  it('rejects bad sizes, off-board squares and junk', () => {
    for (const bad of ['4:a1', '9:a1', '0:a1', '55:a1', '5:f1', '5:a6', '6:g1', '7:h1', 'i1', 'a9', 'a0', '', '5:', ':a1', 'e44', '5-a1', ' e4', 'e4 ']) {
      expect(parseKnightSeed(bad), bad).toBeNull();
    }
  });
  it('round-trips every start on every size', () => {
    for (let size = 5; size <= 8; size++) {
      for (let start = 0; start < size * size; start++) {
        expect(parseKnightSeed(formatKnightSeed({ size, start }))).toEqual({ size, start });
      }
    }
  });
});

describe('knight moves', () => {
  it('parses objects, bare strings and uppercase into the canonical form', () => {
    expect(parseKnightMove({ to: 'f6' }, 8)).toEqual({ to: 'f6' });
    expect(parseKnightMove('f6', 8)).toEqual({ to: 'f6' });
    expect(parseKnightMove('F6', 8)).toEqual({ to: 'f6' });
    expect(parseKnightMove({ to: 'F6', extra: 1 }, 8)).toEqual({ to: 'f6' });
  });
  it('rejects squares off the board and junk', () => {
    expect(parseKnightMove('f6', 5)).toBeNull();
    expect(parseKnightMove({ to: 'a6' }, 5)).toBeNull();
    for (const junk of [null, undefined, 5, true, [], {}, { to: 5 }, { to: null }, 'z9', 'a', 'a1b', '', { to: '' }, ['a1']]) {
      expect(parseKnightMove(junk, 8), JSON.stringify(junk)).toBeNull();
    }
  });
  it('knows knight jumps', () => {
    const n = 8;
    expect(isKnightJump(sq('e4'), sq('f6'), n)).toBe(true);
    expect(isKnightJump(sq('e4'), sq('g5'), n)).toBe(true);
    expect(isKnightJump(sq('e4'), sq('c3'), n)).toBe(true);
    expect(isKnightJump(sq('e4'), sq('e4'), n)).toBe(false);
    expect(isKnightJump(sq('e4'), sq('e6'), n)).toBe(false);
    expect(isKnightJump(sq('e4'), sq('f5'), n)).toBe(false);
    expect(isKnightJump(sq('e4'), sq('h8'), n)).toBe(false);
    expect(isKnightJump(sq('a1'), sq('b3'), n)).toBe(true);
  });
  it('lists unvisited targets inside the board', () => {
    expect(knightTargets(sq('a1'), 8, new Set()).sort()).toEqual([sq('b3'), sq('c2')].sort());
    expect(knightTargets(sq('a1'), 8, new Set([sq('b3')]))).toEqual([sq('c2')]);
    expect(knightTargets(sq('e4'), 8, new Set())).toHaveLength(8);
    expect(knightTargets(sq('a1', 5), 5, new Set())).toHaveLength(2);
  });
  it('names squares from index', () => {
    expect(squareName(0, 5)).toBe('a1');
    expect(squareName(24, 5)).toBe('e5');
    expect(squareName(sq('f6'), 8)).toBe('f6');
  });
});

describe('canStartTour', () => {
  it('allows any start on even boards', () => {
    for (const size of [6, 8]) for (let i = 0; i < size * size; i++) expect(canStartTour(size, i)).toBe(true);
  });
  it('allows only the majority colour on odd boards (parity argument)', () => {
    for (const size of [5, 7]) {
      const total = size * size;
      const majority = (total + 1) / 2;
      let allowed = 0;
      for (let i = 0; i < total; i++) {
        const sameColourAsA1 = ((i % size) + Math.floor(i / size)) % 2 === 0;
        expect(canStartTour(size, i)).toBe(sameColourAsA1);
        if (sameColourAsA1) allowed++;
      }
      // Jumps alternate colours, so n² squares need ceil(n²/2) of the starting colour: only the larger class can start.
      expect(allowed).toBe(majority);
      expect(total - allowed).toBe(majority - 1);
    }
  });
});

describe('knight trial rules', () => {
  const board = (seed: string) => newTrialBoard(KNIGHT_TOUR_ID, seed) as Extract<TrialBoard, { game: 'knight-tour' }>;
  it('starts with the seed square visited', () => {
    expect(board('5:a1')).toEqual({ game: KNIGHT_TOUR_ID, size: 5, path: [0] });
    expect(newTrialBoard(KNIGHT_TOUR_ID, 'nope')).toBeNull();
    expect(trialProgress(board('5:a1'))).toEqual({ done: 1, total: 25 });
    expect(trialScore(board('5:a1'))).toBe(1);
    expect(trialEnd(board('5:a1'))).toBeNull();
  });
  it('rejects a move that is not a jump, off board, or junk as bad-move', () => {
    const b = board('5:a1');
    expect(applyTrialMove(b, { to: 'a2' })).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyTrialMove(b, { to: 'f3' })).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyTrialMove(b, 7)).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('rejects a repeated square as occupied and does not change the board', () => {
    const b = board('5:a1');
    const first = applyTrialMove(b, 'B3');
    expect(first).toMatchObject({ ok: true, move: { to: 'b3' } });
    if (!first.ok) throw new Error('unreachable');
    expect(applyTrialMove(first.board, { to: 'a1' })).toEqual({ ok: false, reason: 'occupied' });
    expect(b.path).toEqual([0]);
  });
  it('wins on a full 5x5 tour', () => {
    const path = knightTour(5, 0) as number[];
    let current: TrialBoard = board('5:a1');
    for (const [i, to] of path.slice(1).entries()) {
      expect(trialEnd(current)).toBeNull();
      const verdict = applyTrialMove(current, { to: squareName(to, 5) });
      if (!verdict.ok) throw new Error(`move ${i} rejected: ${verdict.reason}`);
      current = verdict.board;
    }
    expect(trialEnd(current)).toBe('won');
    expect(trialProgress(current)).toEqual({ done: 25, total: 25 });
    expect(trialScore(current)).toBe(25);
  });
  it('ends stuck on a dead end', () => {
    const path = stuckPath(5, 0);
    let current: TrialBoard = board('5:a1');
    for (const to of path.slice(1)) {
      const verdict = applyTrialMove(current, { to: squareName(to, 5) });
      if (!verdict.ok) throw new Error(verdict.reason);
      current = verdict.board;
    }
    expect(trialEnd(current)).toBe('stuck');
    expect(trialScore(current)).toBe(path.length);
    expect(path.length).toBeLessThan(25);
  });
});

describe('magic square seeds and moves', () => {
  it('parses bare sizes and fixed cells', () => {
    expect(parseSquareSeed('3')).toEqual({ size: 3, fixed: Array(9).fill(null) });
    expect(parseSquareSeed('3:0=8,4=5')).toEqual({ size: 3, fixed: [8, null, null, null, 5, null, null, null, null] });
    expect(parseSquareSeed('4')?.fixed).toHaveLength(16);
    expect(formatSquareSeed({ size: 3, fixed: [8, null, null, null, 5, null, null, null, null] })).toBe('3:0=8,4=5');
    expect(formatSquareSeed({ size: 3, fixed: Array(9).fill(null) })).toBe('3');
  });
  it('rejects duplicates, out of range values and bad formats', () => {
    for (const bad of ['3:0=1,0=2', '3:0=1,1=1', '3:9=1', '3:0=0', '3:0=10', '2', '9', '', '3:', '3:a', '3:0', '3:0=', '3:0=1,', '3:0=1;1=2', '03', '3:-1=2', '3:0=x', '33', ' 3', '3:0=100']) {
      expect(parseSquareSeed(bad), bad).toBeNull();
    }
    expect(parseSquareSeed('4:15=16')).not.toBeNull();
    expect(parseSquareSeed('4:16=1')).toBeNull();
  });
  it('parses moves into {cell, value}', () => {
    expect(parseSquareMove({ cell: 0, value: 5, junk: 1 }, 3)).toEqual({ cell: 0, value: 5 });
    expect(parseSquareMove({ cell: 8, value: null }, 3)).toEqual({ cell: 8, value: null });
    for (const bad of [null, 5, 'a', [], {}, { cell: 9, value: 1 }, { cell: -1, value: 1 }, { cell: 1.5, value: 1 }, { cell: '1', value: 1 }, { cell: 1, value: 0 }, { cell: 1, value: 10 }, { cell: 1, value: '2' }, { cell: 1 }, { cell: 1, value: 2.5 }]) {
      expect(parseSquareMove(bad, 3), JSON.stringify(bad)).toBeNull();
    }
  });
  it('computes lines and magic sums', () => {
    expect(magicSum(3)).toBe(15);
    expect(magicSum(4)).toBe(34);
    const grid = [2, 7, 6, 9, 5, 1, 4, 3, 8];
    const ls = lines(grid, 3);
    expect(ls).toHaveLength(8);
    expect(ls.map((l) => l.sum)).toEqual([15, 15, 15, 15, 15, 15, 15, 15]);
    expect(ls[6]?.cells).toEqual([0, 4, 8]);
    expect(ls[7]?.cells).toEqual([2, 4, 6]);
    const partial = lines([2, null, 6, null, null, null, null, null, null], 3);
    expect(partial[0]).toMatchObject({ sum: 8, full: false });
    expect(partial[4]).toMatchObject({ sum: 0, full: false });
  });
  it('recognises only complete magic squares', () => {
    expect(isMagic([2, 7, 6, 9, 5, 1, 4, 3, 8], 3)).toBe(true);
    expect(isMagic([2, 7, 6, 9, 5, 1, 4, 8, 3], 3)).toBe(false);
    expect(isMagic([2, 7, 6, 9, 5, 1, 4, 3, null], 3)).toBe(false);
    expect(isMagic([8, 3, 4, 1, 5, 9, 6, 7, 2], 3)).toBe(true);
    expect(isMagic([5, 5, 5, 5, 5, 5, 5, 5, 5], 3)).toBe(false);
    expect(isMagic([2, 7, 6], 3)).toBe(false);
    expect(isMagic([16, 3, 2, 13, 5, 10, 11, 8, 9, 6, 7, 12, 4, 15, 14, 1], 4)).toBe(true);
  });
});

describe('magic square trial rules', () => {
  const start = () => newTrialBoard(MAGIC_SQUARE_ID, '3:1=7') as Extract<TrialBoard, { game: 'magic-square' }>;
  const play = (b: TrialBoard, ...moves: unknown[]): TrialBoard => {
    let current = b;
    for (const m of moves) {
      const v = applyTrialMove(current, m);
      if (!v.ok) throw new Error(`rejected ${JSON.stringify(m)}: ${v.reason}`);
      current = v.board;
    }
    return current;
  };
  it('builds the board from the seed', () => {
    expect(start()).toEqual({ game: MAGIC_SQUARE_ID, size: 3, cells: [null, 7, null, null, null, null, null, null, null], fixed: [1] });
    expect(newTrialBoard(MAGIC_SQUARE_ID, '3:0=1,0=2')).toBeNull();
    expect(newTrialBoard(MAGIC_SQUARE_ID, 'x')).toBeNull();
    expect(trialProgress(start())).toEqual({ done: 1, total: 9 });
    expect(trialScore(start())).toBeUndefined();
  });
  it('refuses to touch a fixed cell and bad moves', () => {
    expect(applyTrialMove(start(), { cell: 1, value: 3 })).toEqual({ ok: false, reason: 'fixed-cell' });
    expect(applyTrialMove(start(), { cell: 1, value: null })).toEqual({ ok: false, reason: 'fixed-cell' });
    expect(applyTrialMove(start(), { cell: 9, value: 3 })).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyTrialMove(start(), { cell: 0, value: 10 })).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyTrialMove(start(), 'x')).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('overwrites and clears without mutating the previous board', () => {
    const b = start();
    const one = play(b, { cell: 0, value: 4 });
    expect(b.cells[0]).toBeNull();
    const two = play(one, { cell: 0, value: 2 });
    expect((two as { cells: unknown[] }).cells[0]).toBe(2);
    const three = play(two, { cell: 0, value: null });
    expect((three as { cells: unknown[] }).cells[0]).toBeNull();
    expect(trialProgress(three)).toEqual({ done: 1, total: 9 });
    expect(trialProgress(two)).toEqual({ done: 2, total: 9 });
  });
  it('allows the same value twice and is not magic until correct', () => {
    const b = play(start(), { cell: 0, value: 2 }, { cell: 2, value: 2 });
    expect(trialEnd(b)).toBeNull();
  });
  it('wins on the magic square and never ends otherwise', () => {
    const grid = [2, 7, 6, 9, 5, 1, 4, 3, 8];
    const moves = grid.flatMap((value, cell) => (cell === 1 ? [] : [{ cell, value }]));
    let b: TrialBoard = start();
    for (const [i, m] of moves.entries()) {
      expect(trialEnd(b)).toBeNull();
      b = play(b, m);
      if (i < moves.length - 1) expect(trialEnd(b)).toBeNull();
    }
    expect(trialEnd(b)).toBe('won');
    expect(trialProgress(b)).toEqual({ done: 9, total: 9 });
  });
});

describe('seeds', () => {
  it('randomKnightSeed always parses, sizes 5..8 and a startable square', () => {
    const sizes = new Set<number>();
    for (let i = 0; i < 600; i++) {
      const seed = randomKnightSeed();
      const setup = parseKnightSeed(seed);
      expect(setup, seed).not.toBeNull();
      expect(setup!.size).toBeGreaterThanOrEqual(5);
      expect(setup!.size).toBeLessThanOrEqual(8);
      expect(canStartTour(setup!.size, setup!.start)).toBe(true);
      expect(formatKnightSeed(setup!)).toBe(seed);
      sizes.add(setup!.size);
    }
    expect([...sizes].sort()).toEqual([5, 6, 7, 8]);
  });
  it('randomTrialSeed dispatches by game', () => {
    expect(parseKnightSeed(randomTrialSeed(KNIGHT_TOUR_ID))).not.toBeNull();
    expect(parseSquareSeed(randomTrialSeed(MAGIC_SQUARE_ID))?.size).toBe(3);
  });
  for (const size of [5, 6, 7, 8]) {
    it(`every allowed start has a full tour on ${size}x${size}`, () => {
      for (let start = 0; start < size * size; start++) {
        if (!canStartTour(size, start)) continue;
        const path = knightTour(size, start);
        expect(path, `${size}:${squareName(start, size)}`).not.toBeNull();
        expect(new Set(path).size).toBe(size * size);
        for (let i = 1; i < path!.length; i++) expect(isKnightJump(path![i - 1]!, path![i]!, size)).toBe(true);
      }
    });
  }
  it('loShuSymmetries are 8 distinct magic squares', () => {
    const all = loShuSymmetries();
    expect(all).toHaveLength(8);
    expect(new Set(all.map((g) => g.join())).size).toBe(8);
    for (const g of all) {
      expect(isMagic(g, 3), g.join()).toBe(true);
      expect(g[4]).toBe(5);
    }
  });
  it('randomSquareSeed has one fixed non-centre cell that fits a symmetry', () => {
    const solutions = loShuSymmetries();
    const cellsSeen = new Set<number>();
    for (let i = 0; i < 400; i++) {
      const seed = randomSquareSeed();
      const setup = parseSquareSeed(seed);
      expect(setup, seed).not.toBeNull();
      expect(setup!.size).toBe(3);
      const fixed = setup!.fixed.flatMap((v, c) => (v === null ? [] : [c]));
      expect(fixed, seed).toHaveLength(1);
      const cell = fixed[0]!;
      expect(cell).not.toBe(4);
      cellsSeen.add(cell);
      const value = setup!.fixed[cell]!;
      expect(solutions.some((s) => s[cell] === value), seed).toBe(true);
      expect(squareSolution(setup!.fixed, fixed)[cell]).toBe(value);
    }
    expect(cellsSeen.size).toBe(8);
  });
  it('randomInt stays in range', () => {
    for (const max of [1, 2, 3, 7, 8, 64, 1000]) {
      const seen = new Set<number>();
      for (let i = 0; i < 2000; i++) {
        const v = randomInt(max);
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThan(max);
        seen.add(v);
      }
      if (max <= 8) expect(seen.size).toBe(max);
    }
  });
});

describe('sized seeds', () => {
  it('magicSquares(4) lists 32 distinct magic squares', () => {
    const all = magicSquares(4);
    expect(all).toHaveLength(32);
    expect(new Set(all.map((g) => g.join())).size).toBe(32);
    for (const g of all) {
      expect(isMagic(g, 4), g.join()).toBe(true);
      expect([...g].sort((a, b) => a - b)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    }
  });
  it('magicSquares(3) are exactly the Lo Shu symmetries and other sizes throw', () => {
    expect(magicSquares(3)).toEqual(loShuSymmetries());
    expect(() => magicSquares(5)).toThrow();
  });
  it('randomSquareSeed(4) fixes 4 cells taken from a 4x4 magic square', () => {
    const solutions = magicSquares(4);
    for (let i = 0; i < 300; i++) {
      const seed = randomSquareSeed(4);
      expect(seed.startsWith('4:'), seed).toBe(true);
      const setup = parseSquareSeed(seed);
      expect(setup, seed).not.toBeNull();
      expect(setup!.size).toBe(4);
      const fixed = setup!.fixed.flatMap((v, c) => (v === null ? [] : [c]));
      expect(fixed, seed).toHaveLength(4);
      expect(solutions.some((s) => fixed.every((c) => s[c] === setup!.fixed[c])), seed).toBe(true);
    }
  });
  it('randomSquareSeed(3) keeps one fixed non-centre cell', () => {
    for (let i = 0; i < 100; i++) {
      const setup = parseSquareSeed(randomSquareSeed(3))!;
      const fixed = setup.fixed.flatMap((v, c) => (v === null ? [] : [c]));
      expect(setup.size).toBe(3);
      expect(fixed).toHaveLength(1);
      expect(fixed[0]).not.toBe(4);
    }
  });
  it('randomTrialSeed passes the size through', () => {
    expect(parseSquareSeed(randomTrialSeed(MAGIC_SQUARE_ID, 4))?.size).toBe(4);
    expect(parseKnightSeed(randomTrialSeed(KNIGHT_TOUR_ID, 6))?.size).toBe(6);
  });
  for (const size of [5, 6, 7, 8]) {
    it(`randomKnightSeed(${size}) has that size and a startable square`, () => {
      for (let i = 0; i < 100; i++) {
        const setup = parseKnightSeed(randomKnightSeed(size));
        expect(setup).not.toBeNull();
        expect(setup!.size).toBe(size);
        expect(canStartTour(size, setup!.start)).toBe(true);
      }
    });
  }
});

describe('parseClientMessage start', () => {
  const ok = (m: object) => parseClientMessage(JSON.stringify(m));
  it('keeps a valid game, size and ticket', () => {
    expect(ok({ t: 'start' })).toEqual({ t: 'start' });
    expect(ok({ t: 'start', game: 'magic-square', size: 4 })).toEqual({ t: 'start', game: 'magic-square', size: 4 });
    expect(ok({ t: 'start', game: 'knight-tour' })).toEqual({ t: 'start', game: 'knight-tour' });
    expect(ok({ t: 'start', size: 8, ticket: 'abc' })).toEqual({ t: 'start', size: 8, ticket: 'abc' });
    expect(ok({ t: 'start', size: 3 })).toEqual({ t: 'start', size: 3 });
  });
  it('refuses a bad game, size or ticket', () => {
    for (const bad of [
      { game: 'three-in-a-row' },
      { game: 'nope' },
      { game: 5 },
      { game: null },
      { size: 2 },
      { size: 9 },
      { size: 4.5 },
      { size: '5' },
      { size: null },
      { size: -4 },
      { ticket: '' },
      { ticket: 3 },
      { game: 'magic-square', size: 9 },
      { game: 'bad', ticket: 'abc' },
    ]) {
      expect(ok({ t: 'start', ...bad }), JSON.stringify(bad)).toBeNull();
    }
  });
});

