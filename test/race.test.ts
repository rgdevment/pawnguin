import { describe, expect, it } from 'vitest';
import type { Lookup } from '../src/client/views/competitors';
import { finishTime, leaderText, runNote, runScore, type RaceModel } from '../src/client/views/race';
import { compareRuns, racePhase, racePlacements, raceStandings, trialReach, type RaceRun } from '../src/shared/competition/race';
import { KNIGHT_TOUR_ID } from '../src/shared/games/knight-tour';
import { MAGIC_SQUARE_ID, lines, type Grid } from '../src/shared/games/magic-square';
import { TRIAL_GAME_IDS, type TrialGameId } from '../src/shared/games/trials';

const run = (playerId: string, status: RaceRun['status'], reach: number, timeMs: number | null, voided = false): RaceRun => ({
  playerId,
  status,
  reach,
  goal: 25,
  timeMs,
  voided,
});

const places = (runs: readonly RaceRun[], game: TrialGameId = KNIGHT_TOUR_ID): Record<string, number | null> =>
  Object.fromEntries(raceStandings(game, runs).map((s) => [s.run.playerId, s.place]));

const order = (runs: readonly RaceRun[], game: TrialGameId = KNIGHT_TOUR_ID): string[] => raceStandings(game, runs).map((s) => s.run.playerId);

function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const combos: RaceRun[] = [0, 1, 2, 25].flatMap((reach) => [
  ...(reach < 25 ? [run('', 'playing', reach, null)] : []),
  ...[0, 1000, 2000].flatMap((time) =>
    reach === 25 ? [run('', 'won', reach, time)] : [run('', 'stuck', reach, time), run('', 'quit', reach, time)],
  ),
]).map((r, i) => ({ ...r, playerId: `p${i}` }));

describe.each(TRIAL_GAME_IDS)('raceStandings in %s', (game) => {
  it('puts finishers first by time, then by reach', () => {
    const runs = [
      run('near', 'quit', 3, 100),
      run('won-slow', 'won', 25, 8000),
      run('far', 'stuck', 20, 9000),
      run('won-fast', 'won', 25, 5000),
    ];
    expect(order(runs, game)).toEqual(['won-fast', 'won-slow', 'far', 'near']);
    expect(Object.values(places(runs, game))).toEqual([1, 2, 3, 4]);
  });
  it('ties an exact finishing time and skips the next place', () => {
    const runs = [run('a', 'won', 25, 5000), run('b', 'won', 25, 5000), run('c', 'won', 25, 5001)];
    expect(places(runs, game)).toEqual({ a: 1, b: 1, c: 3 });
  });
  it('ranks an unfinished run by how far it got, whatever its status or time', () => {
    expect(order([run('quit', 'quit', 4, 100), run('playing', 'playing', 10, null)], game)).toEqual(['playing', 'quit']);
    expect(order([run('playing', 'playing', 4, null), run('quit', 'quit', 10, 100)], game)).toEqual(['quit', 'playing']);
  });
  it('gives voided runs no place and no slot', () => {
    const runs = [run('cheat', 'won', 25, 1, true), run('a', 'won', 25, 5000), run('b', 'quit', 2, 100)];
    expect(places(runs, game)).toEqual({ cheat: null, a: 1, b: 2 });
    expect(order(runs, game)).toEqual(['a', 'b', 'cheat']);
    expect(racePlacements(raceStandings(game, runs))).toEqual([
      { id: 'a', place: 1 },
      { id: 'b', place: 2 },
    ]);
  });
  it('gives the same places whatever the input order', () => {
    const random = mulberry(7);
    const expected = places(combos, game);
    for (let i = 0; i < 100; i++) {
      const shuffled = combos.map((r) => ({ r, key: random() })).sort((a, b) => a.key - b.key).map((x) => x.r);
      expect(places(shuffled, game)).toEqual(expected);
    }
  });
});

describe('breaking ties between unfinished runs', () => {
  const stopped = [run('late', 'stuck', 10, 9000), run('soon', 'quit', 10, 100), run('playing', 'playing', 10, null)];

  it('uses the time in the knight tour, a running attempt last', () => {
    expect(order(stopped)).toEqual(['soon', 'late', 'playing']);
    expect(places(stopped)).toEqual({ soon: 1, late: 2, playing: 3 });
    expect(places([run('a', 'playing', 10, null), run('b', 'playing', 10, null)])).toEqual({ a: 1, b: 1 });
    expect(places([run('a', 'quit', 10, 500), run('b', 'stuck', 10, 500)])).toEqual({ a: 1, b: 1 });
  });
  it('shares the place in the magic square', () => {
    expect(places(stopped, MAGIC_SQUARE_ID)).toEqual({ late: 1, soon: 1, playing: 1 });
    expect(places([...stopped, run('behind', 'quit', 9, 1)], MAGIC_SQUARE_ID)).toEqual({ late: 1, soon: 1, playing: 1, behind: 4 });
  });
  it('has no special rule at reach 0', () => {
    const none = [run('slow', 'stuck', 0, 9000), run('fast', 'quit', 0, 10)];
    expect(places(none)).toEqual({ fast: 1, slow: 2 });
    expect(places(none, MAGIC_SQUARE_ID)).toEqual({ slow: 1, fast: 1 });
  });
});

describe.each(TRIAL_GAME_IDS)('compareRuns in %s', (game) => {
  const table = combos.map((a) => combos.map((b) => Math.sign(compareRuns(game, a, b))));

  it('is antisymmetric', () => {
    for (let a = 0; a < combos.length; a++) {
      for (let b = 0; b < combos.length; b++) {
        expect(table[a]![b]! + table[b]![a]!, `${JSON.stringify(combos[a])} ${JSON.stringify(combos[b])}`).toBe(0);
      }
    }
  });
  it('is transitive, ties included', () => {
    const broken: string[] = [];
    for (let a = 0; a < combos.length; a++) {
      for (let b = 0; b < combos.length; b++) {
        for (let c = 0; c < combos.length; c++) {
          const ab = table[a]![b]!;
          const bc = table[b]![c]!;
          if (ab > 0 || bc > 0) continue;
          const expected = ab === 0 && bc === 0 ? 0 : -1;
          if (table[a]![c] !== expected) broken.push(`${a} ${b} ${c}`);
        }
      }
    }
    expect(broken).toEqual([]);
  });
});

describe('trialReach', () => {
  const square = (cells: Grid, fixed: number[] = []) => trialReach({ game: MAGIC_SQUARE_ID, size: 3, cells, fixed });
  const solved = [2, 7, 6, 9, 5, 1, 4, 3, 8];
  const empty = (): Grid => Array<number | null>(9).fill(null);

  it('counts the squares the knight visited', () => {
    expect(trialReach({ game: KNIGHT_TOUR_ID, size: 5, path: [0] })).toEqual({ reach: 1, goal: 25 });
    expect(trialReach({ game: KNIGHT_TOUR_ID, size: 8, path: [0, 10, 4] })).toEqual({ reach: 3, goal: 64 });
  });
  it('reaches the goal on a solved square', () => {
    expect(square(solved)).toEqual({ reach: 8, goal: 8 });
    expect(square(solved, [0, 4])).toEqual({ reach: 8, goal: 8 });
  });
  it('starts at zero on an empty board', () => {
    expect(square(empty())).toEqual({ reach: 0, goal: 8 });
  });
  it('gives nothing for filling cells with any numbers', () => {
    const cells = [1, 2, 5, 3, 4, 6, 7, 8, 9];
    expect(lines(cells, 3).filter((line) => line.sum === 15)).toEqual([]);
    expect(square(cells)).toEqual({ reach: 0, goal: 8 });
  });
  it('counts a line the player completed, not a partial one', () => {
    expect(square([2, 7, 6, null, null, null, null, null, null])).toEqual({ reach: 1, goal: 8 });
    expect(square([9, 6, null, null, null, null, null, null, null])).toEqual({ reach: 0, goal: 8 });
  });
  it('does not count lines that came given', () => {
    const cells = [2, 7, 6, null, null, null, null, null, null];
    expect(square(cells, [0, 1, 2])).toEqual({ reach: 0, goal: 7 });
  });
  it('does not count lines with repeated numbers', () => {
    expect(square(Array<number>(9).fill(5))).toEqual({ reach: 0, goal: 8 });
    expect(square([2, 7, 6, 2, null, null, null, null, null])).toEqual({ reach: 0, goal: 8 });
  });
});

describe('racePhase', () => {
  it('waits until someone starts', () => {
    expect(racePhase([], [])).toBe('waiting');
    expect(racePhase([], ['a'])).toBe('waiting');
  });
  it('runs while someone plays or is still expected', () => {
    expect(racePhase([run('a', 'playing', 1, null)], ['a'])).toBe('running');
    expect(racePhase([run('a', 'won', 25, 1)], ['a', 'b'])).toBe('running');
  });
  it('is over once every expected player has finished', () => {
    expect(racePhase([run('a', 'won', 25, 1), run('b', 'quit', 2, 5)], ['a', 'b'])).toBe('over');
    expect(racePhase([run('a', 'stuck', 3, 1)], [])).toBe('over');
  });
});

describe('race texts', () => {
  it('writes a finishing time with tenths', () => {
    expect(finishTime(65_432)).toBe('01:05,4');
    expect(finishTime(999)).toBe('00:00,9');
    expect(finishTime(3_600_000)).toBe('1:00:00,0');
    expect(finishTime(-5)).toBe('00:00,0');
  });
  it('writes the score', () => {
    expect(runScore(KNIGHT_TOUR_ID, run('a', 'quit', 1, 5))).toBe('1 casilla');
    expect(runScore(KNIGHT_TOUR_ID, run('a', 'playing', 12, null))).toBe('12 casillas');
    expect(runScore(KNIGHT_TOUR_ID, run('a', 'won', 25, 65_432))).toBe('25 casillas · 01:05,4');
    expect(runScore(MAGIC_SQUARE_ID, { ...run('a', 'quit', 3, 5), goal: 8 })).toBe('3 de 8 líneas');
    expect(runScore(MAGIC_SQUARE_ID, { ...run('a', 'quit', 0, 5), goal: 1 })).toBe('0 de 1 línea');
    expect(runScore(MAGIC_SQUARE_ID, run('a', 'won', 25, 65_432))).toBe('01:05,4');
    expect(runScore(MAGIC_SQUARE_ID, run('a', 'won', 25, 1, true))).toBe('no válido');
  });
  it('writes the note', () => {
    expect(runNote(KNIGHT_TOUR_ID, run('a', 'won', 25, 1))).toBe('terminó');
    expect(runNote(KNIGHT_TOUR_ID, run('a', 'playing', 2, null))).toBe('2 casillas');
    expect(runNote(KNIGHT_TOUR_ID, run('a', 'stuck', 2, 1))).toBe('2 casillas · sin salida');
    expect(runNote(KNIGHT_TOUR_ID, run('a', 'quit', 2, 1))).toBe('2 casillas · se rindió');
    expect(runNote(KNIGHT_TOUR_ID, run('a', 'won', 25, 1, true))).toBe('no válido');
  });

  const lookup: Lookup = (id) => ({ id, name: id.toUpperCase(), color: '#000', online: true, mine: id === 'me' });
  const leader = (runs: RaceRun[], phase: RaceModel['phase']): string =>
    leaderText({ game: KNIGHT_TOUR_ID, phase, lookup, waiting: [], standings: raceStandings(KNIGHT_TOUR_ID, runs).map((s) => ({ ...s, startedAt: 0 })) });

  it('names nobody until someone finishes', () => {
    expect(leader([], 'waiting')).toBe('');
    expect(leader([run('a', 'playing', 20, null)], 'running')).toBe('');
    expect(leader([run('a', 'quit', 20, 5)], 'over')).toBe('');
    expect(leader([run('a', 'won', 25, 5, true)], 'over')).toBe('');
  });
  it('names the leader while running and the winner once over', () => {
    expect(leader([run('a', 'won', 25, 5), run('me', 'playing', 2, null)], 'running')).toBe('En el 1.º: A');
    expect(leader([run('me', 'won', 25, 5)], 'running')).toBe('En el 1.º: tú');
    expect(leader([run('a', 'won', 25, 5), run('me', 'won', 25, 9)], 'over')).toBe('Ganó A');
    expect(leader([run('me', 'won', 25, 5)], 'over')).toBe('¡Ganaste la carrera!');
    expect(leader([run('a', 'won', 25, 5), run('me', 'won', 25, 5)], 'over')).toBe('Empatan en el 1.º: A y tú');
  });
});
