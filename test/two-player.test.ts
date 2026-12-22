import { describe, expect, it } from 'vitest';
import { otherSeat, parseSquare, playerResults, resultOf, squareName, thinkingTimes, type TwoPlayerOutcome } from '../src/shared/games/two-player';

describe('otherSeat', () => {
  it('flips the seat', () => {
    expect(otherSeat(0)).toBe(1);
    expect(otherSeat(1)).toBe(0);
  });
});

describe('resultOf', () => {
  it('reports win and loss by seat', () => {
    const outcome: TwoPlayerOutcome<string> = { kind: 'win', seat: 1, reason: 'checkmate' };
    expect(resultOf(outcome, 1)).toBe('win');
    expect(resultOf(outcome, 0)).toBe('loss');
  });
  it('reports a draw for both seats', () => {
    const outcome: TwoPlayerOutcome<string> = { kind: 'draw', reason: 'stalemate' };
    expect(resultOf(outcome, 0)).toBe('draw');
    expect(resultOf(outcome, 1)).toBe('draw');
  });
});

describe('thinkingTimes', () => {
  it('returns zeros without moves', () => {
    expect(thinkingTimes(1000, [])).toEqual([0, 0]);
  });
  it('attributes each gap to the seat that moved, alternating from seat 0', () => {
    // seat 0: 500 + 800, seat 1: 300 + 400
    expect(thinkingTimes(1000, [1500, 1800, 2600, 3000])).toEqual([1300, 700]);
  });
  it('starts with seat 1 when first = 1', () => {
    expect(thinkingTimes(1000, [1500, 1800, 2600, 3000], 1)).toEqual([700, 1300]);
    expect(thinkingTimes(0, [10], 1)).toEqual([0, 10]);
  });
  it('clamps out-of-order timestamps to 0 and keeps the latest as reference', () => {
    expect(thinkingTimes(1000, [1500, 1200, 2000])).toEqual([1000, 0]);
  });
  it('clamps timestamps earlier than the start to 0', () => {
    expect(thinkingTimes(1000, [900])).toEqual([0, 0]);
    expect(thinkingTimes(1000, [900, 1100])).toEqual([0, 100]);
  });
  it('sums to the elapsed time for ordered timestamps', () => {
    const [a, b] = thinkingTimes(5, [7, 12, 12, 40, 41]);
    expect(a + b).toBe(36);
  });
});

describe('playerResults', () => {
  const players: [string, string] = ['ana', 'beto'];
  it('credits a win to the winning seat', () => {
    expect(playerResults({ kind: 'win', seat: 0, reason: 'checkmate' }, players, [100, 200])).toEqual([
      { playerId: 'ana', seat: 0, result: 'win', reason: 'checkmate', timeMs: 100 },
      { playerId: 'beto', seat: 1, result: 'loss', reason: 'checkmate', timeMs: 200 },
    ]);
  });
  it('credits a win to seat 1', () => {
    const [a, b] = playerResults({ kind: 'win', seat: 1, reason: 'no-moves' }, players, [1, 2]);
    expect(a.result).toBe('loss');
    expect(b.result).toBe('win');
    expect(b.playerId).toBe('beto');
  });
  it('gives both players a draw', () => {
    const [a, b] = playerResults({ kind: 'draw', reason: 'repetition' }, players, [3, 4]);
    expect([a.result, b.result]).toEqual(['draw', 'draw']);
    expect([a.reason, b.reason]).toEqual(['repetition', 'repetition']);
    expect([a.timeMs, b.timeMs]).toEqual([3, 4]);
  });
});

describe('squareName / parseSquare', () => {
  it('names the corners and a middle square', () => {
    expect(squareName(0)).toBe('a1');
    expect(squareName(7)).toBe('h1');
    expect(squareName(56)).toBe('a8');
    expect(squareName(63)).toBe('h8');
    expect(squareName(12)).toBe('e2');
  });
  it('round-trips all 64 squares', () => {
    for (let i = 0; i < 64; i++) expect(parseSquare(squareName(i)), squareName(i)).toBe(i);
  });
  it('accepts uppercase files', () => {
    expect(parseSquare('E2')).toBe(12);
  });
  it('rejects invalid input', () => {
    for (const bad of ['', 'e', 'e22', 'ee', '1a', 'i1', 'a0', 'a9', 'a-', ' e2', 'e2 ', 'z9']) {
      expect(parseSquare(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});
