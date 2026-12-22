import { describe, expect, it } from 'vitest';
import { countText, placeText, playersLookup, shownName } from '../src/client/views/competitors';
import { duelPlacements, podium, rank, type Placement } from '../src/shared/competition/podium';
import { playerResults, type TwoPlayerOutcome } from '../src/shared/games/two-player';
import type { PublicState } from '../src/shared/protocol';

const byValue = (a: number, b: number): number => a - b;
const placed = (...entries: [string, number][]): Placement[] => entries.map(([id, place]) => ({ id, place }));

describe('rank', () => {
  it('returns nothing for nothing', () => {
    expect(rank([], byValue)).toEqual([]);
  });
  it('shares a place between ties and uses up the next ones', () => {
    expect(rank([20, 10, 10], byValue)).toEqual([
      { item: 10, place: 1 },
      { item: 10, place: 1 },
      { item: 20, place: 3 },
    ]);
    expect(rank([1, 2, 2, 2, 3], byValue).map((r) => r.place)).toEqual([1, 2, 2, 2, 5]);
  });
  it('does not reorder the input', () => {
    const items = [3, 1, 2];
    rank(items, byValue);
    expect(items).toEqual([3, 1, 2]);
  });
});

describe('podium', () => {
  it('is empty without competitors', () => {
    expect(podium([])).toEqual({ steps: [], rest: [] });
  });
  it('has one step for one competitor', () => {
    expect(podium(placed(['a', 1]))).toEqual({ steps: [{ place: 1, ids: ['a'] }], rest: [] });
  });
  it('has two steps for two competitors', () => {
    expect(podium(placed(['b', 2], ['a', 1]))).toEqual({
      steps: [
        { place: 1, ids: ['a'] },
        { place: 2, ids: ['b'] },
      ],
      rest: [],
    });
  });
  it('keeps the first three places on steps and sorts the rest', () => {
    const result = podium(placed(['f', 6], ['c', 3], ['a', 1], ['e', 5], ['b', 2], ['g', 7], ['d', 4]));
    expect(result.steps.map((s) => s.ids)).toEqual([['a'], ['b'], ['c']]);
    expect(result.rest).toEqual(placed(['d', 4], ['e', 5], ['f', 6], ['g', 7]));
  });
  it('shares the first and third steps between ties', () => {
    expect(podium(placed(['e', 5], ['a', 1], ['b', 1], ['c', 3], ['d', 3]))).toEqual({
      steps: [
        { place: 1, ids: ['a', 'b'] },
        { place: 3, ids: ['c', 'd'] },
      ],
      rest: placed(['e', 5]),
    });
  });
});

describe('duelPlacements', () => {
  const duel = (outcome: TwoPlayerOutcome<string>): Placement[] => duelPlacements(playerResults(outcome, ['ana', 'beto'], [10, 20]));

  it('puts the winner first from either seat', () => {
    expect(duel({ kind: 'win', seat: 0, reason: 'checkmate' })).toEqual(placed(['ana', 1], ['beto', 2]));
    expect(duel({ kind: 'win', seat: 1, reason: 'checkmate' })).toEqual(placed(['beto', 1], ['ana', 2]));
  });
  it('leaves both first on a draw, whatever their times', () => {
    expect(duel({ kind: 'draw', reason: 'stalemate' })).toEqual(placed(['ana', 1], ['beto', 1]));
  });
});

describe('competitor texts and lookup', () => {
  it('marks the own name', () => {
    const base = { id: 'a', name: 'Ana', color: '#000', online: true };
    expect(shownName({ ...base, mine: true })).toBe('Ana (tú)');
    expect(shownName({ ...base, mine: false })).toBe('Ana');
  });
  it('writes places and counts', () => {
    expect(placeText(1)).toBe('1.º');
    expect(placeText(null)).toBe('—');
    expect(countText(1, 'línea', 'líneas')).toBe('1 línea');
    expect(countText(0, 'línea', 'líneas')).toBe('0 líneas');
    expect(countText(2, 'línea', 'líneas')).toBe('2 líneas');
  });
  it('finds players and falls back for unknown ones', () => {
    const state = { players: [{ id: 'a', name: 'Ana', online: true }, { id: 'b', name: 'Beto', online: false }] } as unknown as PublicState;
    const lookup = playersLookup(state, 'b');
    expect(lookup('a')).toMatchObject({ name: 'Ana', online: true, mine: false });
    expect(lookup('b')).toMatchObject({ name: 'Beto', online: false, mine: true });
    expect(lookup('a').color).not.toBe(lookup('b').color);
    expect(lookup('z')).toMatchObject({ id: 'z', name: 'Alguien', online: false, mine: false });
  });
});
