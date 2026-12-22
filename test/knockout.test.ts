import { describe, expect, it } from 'vitest';
import type { Lookup } from '../src/client/views/competitors';
import { matchText, myStatus, roundName } from '../src/client/views/knockout';
import {
  RETURN_GRACE_MS,
  START_LIMIT_MS,
  createKnockout,
  finalMatch,
  isReady,
  knockoutOver,
  knockoutPlacements,
  knockoutRounds,
  loserOf,
  matchesWon,
  missStart,
  openingSide,
  readyMatchOf,
  readyMatches,
  recordGame,
  renewStarts,
  rivalBack,
  stillPlaying,
  thirdPlaceMatch,
  winnerOf,
  withdraw,
  type KnockoutState,
  type Side,
} from '../src/shared/competition/knockout';
import { otherSeat, playerResults, type PlayerResult, type TwoPlayerOutcome } from '../src/shared/games/two-player';

const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${i}`);

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const start = (entrants: readonly string[], at = 0): KnockoutState => freeze(createKnockout(freeze([...entrants]), at)!);

type Results = [PlayerResult, PlayerResult];

// `winner` is null for a draw; `first` is the side that takes seat 0.
function results(state: KnockoutState, id: number, winner: string | null, times: [number, number] = [0, 0], first: Side = 0): Results {
  const match = state.matches[id]!;
  const seated: [string, string] = [match.players[first]!, match.players[otherSeat(first)]!];
  const outcome: TwoPlayerOutcome<string> =
    winner === null ? { kind: 'draw', reason: 'agreement' } : { kind: 'win', seat: seated.indexOf(winner) as Side, reason: 'checkmate' };
  const bySeat: [number, number] = first === 0 ? times : [times[1], times[0]];
  return freeze(playerResults(outcome, seated, bySeat));
}

let round = 0;
function play(state: KnockoutState, id: number, winner: string | null, times?: [number, number], first?: Side, at = 0): KnockoutState {
  return freeze(recordGame(state, id, ++round, results(state, id, winner, times, first), at));
}

const win = (state: KnockoutState, id: number, winner: string): KnockoutState => play(state, id, winner);
const leave = (state: KnockoutState, id: string, at = 0): KnockoutState => freeze(withdraw(state, id, at));

function finish(state: KnockoutState): KnockoutState {
  for (let guard = 0; !knockoutOver(state); guard++) {
    expect(guard).toBeLessThan(200);
    const id = readyMatches(state)[0]!;
    state = win(state, id, state.matches[id]!.players[0]!);
  }
  return state;
}

function expectValidEnd(state: KnockoutState): void {
  const n = state.entrants.length;
  expect(knockoutOver(state)).toBe(true);
  expect(readyMatches(state)).toEqual([]);
  const placements = knockoutPlacements(state);
  expect(placements.map((p) => p.id).sort()).toEqual([...state.entrants].sort());
  for (const place of n >= 3 ? [1, 2, 3] : [1, 2]) expect(placements.filter((p) => p.place === place)).toHaveLength(1);
  expect(placements.filter((p) => p.place === 4)).toHaveLength(n >= 4 ? 1 : 0);
  expect(placements.map((p) => p.place)).toEqual(placements.map((p) => p.place).sort((a, b) => a - b));
}

const sizes = Array.from({ length: 63 }, (_, i) => i + 2);

describe('createKnockout', () => {
  it('rejects fewer than two entrants or repeated ones', () => {
    expect(createKnockout([], 0)).toBeNull();
    expect(createKnockout(['a'], 0)).toBeNull();
    expect(createKnockout(['a', 'a'], 0)).toBeNull();
    expect(createKnockout(['a', 'b', 'a'], 0)).toBeNull();
  });

  it.each(sizes)('builds and completes a valid bracket for %i entrants', (n) => {
    const entrants = names(n);
    const state = start(entrants, 5);
    const [first, ...later] = knockoutRounds(state);
    const firstPlayers = first!.flatMap((id) => [...state.matches[id]!.players]);
    expect(firstPlayers.filter((p) => p !== null).sort()).toEqual([...entrants].sort());
    for (const id of first!) expect(state.matches[id]!.players.some((p) => p !== null)).toBe(true);
    const byes = first!.length * 2 - n;
    const passed = first!.filter((id) => state.matches[id]!.decision === 'bye').map((id) => winnerOf(state.matches[id]));
    expect(passed.sort()).toEqual(entrants.slice(0, byes).sort());

    const end = finish(state);
    for (const id of later.flat()) expect(end.matches[id]!.decision).not.toBe('bye');
    const third = thirdPlaceMatch(end);
    if (third !== null) expect(end.matches[third]!.decision === 'bye').toBe(n === 3);
    expect(end.matches.filter((m) => m.decision !== 'bye')).toHaveLength(n - 1 + (n >= 4 ? 1 : 0));
    expect(end.matches.reduce((sum, m) => sum + m.games.length, 0)).toBe(n - 1 + (n >= 4 ? 1 : 0));
    expectValidEnd(end);
  });
});

describe('recordGame', () => {
  const two = start(['a', 'b'], 10);

  it('decides a match with the winner on either side and in either seat', () => {
    for (const winner of ['a', 'b']) {
      for (const first of [0, 1] as const) {
        const end = play(two, 0, winner, [1, 2], first);
        expect(winnerOf(end.matches[0])).toBe(winner);
        expect(end.matches[0]).toMatchObject({ decision: 'game', readyAt: null });
        expect(end.matches[0]!.games[0]).toMatchObject({ first, timesMs: [1, 2] });
      }
    }
  });

  it('asks for a rematch with swapped sides after a draw', () => {
    const drawn = play(two, 0, null, [1, 2], 0, 500);
    expect(isReady(drawn.matches[0])).toBe(true);
    expect(drawn.matches[0]!.readyAt).toBe(500);
    expect(openingSide(drawn, 0)).toBe(1);
    expect(openingSide(play(two, 0, null, [1, 2], 1), 0)).toBe(0);
    const end = play(drawn, 0, 'b', [1, 2], 1);
    expect(winnerOf(end.matches[0])).toBe('b');
    expect(end.matches[0]!.decision).toBe('game');
  });

  it('lets two draws be decided by the least total time, whatever the seats', () => {
    // Totals by side are 110 and 60; the last game alone would favour side 0.
    const one = play(two, 0, null, [100, 10], 0);
    const end = play(one, 0, null, [10, 50], 1);
    expect(end.matches[0]).toMatchObject({ winner: 1, decision: 'time' });
    const other = play(play(two, 0, null, [10, 100], 0), 0, null, [50, 10], 1);
    expect(other.matches[0]).toMatchObject({ winner: 0, decision: 'time' });
  });

  it('draws lots for the same time: whoever comes first in entrants', () => {
    let state = start(['a', 'b', 'c', 'd']);
    state = win(win(state, 0, 'd'), 1, 'b');
    const id = finalMatch(state);
    expect(state.matches[id]!.players).toEqual(['d', 'b']);
    state = play(play(state, id, null, [30, 70], 0), id, null, [70, 30], 1);
    expect(state.matches[id]!.decision).toBe('lot');
    expect(winnerOf(state.matches[id])).toBe('b');
  });

  it('records a round only once', () => {
    const played = results(two, 0, null);
    const once = freeze(recordGame(two, 0, 900, played, 1));
    expect(isReady(once.matches[0])).toBe(true);
    expect(recordGame(once, 0, 900, played, 2)).toBe(once);
  });

  it('ignores strangers, matches that are not ready and decided ones', () => {
    const four = start(['a', 'b', 'c', 'd']);
    const stranger = freeze(playerResults({ kind: 'win', seat: 0, reason: 'x' }, ['a', 'z'], [0, 0]));
    const reversed = freeze(playerResults({ kind: 'win', seat: 0, reason: 'x' }, ['z', 'd'], [0, 0]));
    const twice = freeze(playerResults({ kind: 'win', seat: 0, reason: 'x' }, ['a', 'a'], [0, 0]));
    const elsewhere = results(four, 1, 'b');
    for (const bad of [stranger, reversed, twice, elsewhere]) expect(recordGame(four, 0, 901, bad, 0)).toBe(four);
    expect(recordGame(four, finalMatch(four), 902, elsewhere, 0)).toBe(four);
    expect(recordGame(four, 99, 902, elsewhere, 0)).toBe(four);
    const decided = win(four, 0, 'a');
    expect(recordGame(decided, 0, 903, results(four, 0, 'd'), 0)).toBe(decided);
  });
});

describe('withdraw', () => {
  const four = start(['a', 'b', 'c', 'd']);

  it('ignores strangers and whoever already left', () => {
    expect(withdraw(four, 'z', 0)).toBe(four);
    const gone = leave(four, 'a');
    expect(withdraw(gone, 'a', 0)).toBe(gone);
  });

  it('loses the semifinal and the third place match too', () => {
    let state = leave(four, 'a');
    expect(state.matches[0]).toMatchObject({ winner: 1, decision: 'withdrawal' });
    state = win(state, 1, 'b');
    const third = thirdPlaceMatch(state)!;
    expect(winnerOf(state.matches[third])).toBe('c');
    expect(state.matches[third]!.decision).toBe('withdrawal');
    const end = finish(state);
    expectValidEnd(end);
    expect(knockoutPlacements(end).find((p) => p.id === 'a')!.place).toBe(4);
  });

  it('works during a match with a draw already played', () => {
    const state = leave(play(four, 0, null), 'd');
    expect(state.matches[0]).toMatchObject({ winner: 0, decision: 'withdrawal' });
    expect(state.matches[0]!.games).toHaveLength(1);
  });

  it('loses the next match when leaving after winning one', () => {
    let state = leave(win(four, 0, 'a'), 'a');
    expect(winnerOf(state.matches[0])).toBe('a');
    state = win(state, 1, 'b');
    const final = finalMatch(state);
    expect(winnerOf(state.matches[final])).toBe('b');
    expect(state.matches[final]!.decision).toBe('withdrawal');
    expectValidEnd(finish(state));
  });

  it('works after a lost semifinal, giving away third place', () => {
    let state = win(win(four, 0, 'a'), 1, 'b');
    state = leave(state, 'd');
    expect(winnerOf(state.matches[thirdPlaceMatch(state)!])).toBe('c');
    expectValidEnd(finish(state));
  });

  it('sends on the second to leave from one match, who then loses the next', () => {
    let state = leave(leave(four, 'a'), 'd');
    expect(winnerOf(state.matches[0])).toBe('d');
    state = win(state, 1, 'b');
    expect(winnerOf(state.matches[finalMatch(state)])).toBe('b');
    expect(winnerOf(state.matches[thirdPlaceMatch(state)!])).toBe('c');
    expectValidEnd(state);
  });

  it('gives third place to whoever stayed longer when both left before it was set', () => {
    for (const [one, other] of [
      ['a', 'b'],
      ['b', 'a'],
    ] as const) {
      const state = leave(leave(four, one), other);
      expect(winnerOf(state.matches[thirdPlaceMatch(state)!])).toBe(other);
      expectValidEnd(finish(state));
    }
  });

  it('changes nothing for whoever is already out', () => {
    const bye = win(start(['a', 'b', 'c']), 1, 'b');
    expect(withdraw(bye, 'c', 9)).toBe(bye);
    const eight = start(names(8));
    const id = readyMatches(eight)[0]!;
    const played = win(eight, id, eight.matches[id]!.players[0]!);
    expect(withdraw(played, loserOf(played.matches[id])!, 9)).toBe(played);
    const third = win(win(win(four, 0, 'a'), 1, 'b'), thirdPlaceMatch(four)!, 'c');
    for (const id of ['c', 'd']) expect(withdraw(third, id, 9)).toBe(third);
  });

  it('does nothing once everything is over', () => {
    const end = finish(four);
    for (const id of end.entrants) expect(withdraw(end, id, 9)).toBe(end);
  });
});

describe('missStart', () => {
  const two = start(['a', 'b'], 1000);
  const late = 1000 + START_LIMIT_MS;

  it('does nothing before the limit', () => {
    for (const online of [[true, false], [false, false], [true, true]] as const) expect(missStart(two, 0, online, late - 1)).toBe(two);
    expect(missStart(two, 99, [true, false], late)).toBe(two);
  });
  it('sends on whoever is there', () => {
    expect(missStart(two, 0, [true, false], late).matches[0]).toMatchObject({ winner: 0, decision: 'no-show', readyAt: null });
    expect(missStart(two, 0, [false, true], late).matches[0]).toMatchObject({ winner: 1, decision: 'no-show', readyAt: null });
    expect(missStart(two, 0, [false, true], late + 1).matches[0]!.winner).toBe(1);
  });
  it.each([true, false])('fails whoever had to move first when both online are %s', (online) => {
    expect(missStart(two, 0, [online, online], late).matches[0]).toMatchObject({ winner: 1, decision: 'no-show', readyAt: null });
    const drawn = play(two, 0, null, [0, 0], 0, 1000);
    expect(missStart(drawn, 0, [online, online], late).matches[0]).toMatchObject({ winner: 0, decision: 'no-show', readyAt: null });
  });
  it('does nothing on a decided match', () => {
    const end = win(two, 0, 'a');
    expect(missStart(end, 0, [false, true], late * 2)).toBe(end);
  });
});

describe('rivalBack', () => {
  // `a` opens the first game.
  const two = start(['a', 'b'], 1000);
  const late = 1000 + START_LIMIT_MS;

  it('leaves time to open when the rival returns at the last moment', () => {
    const at = late - 10_000;
    const moved = rivalBack(two, 'b', at);
    expect(moved.matches[0]!.readyAt).toBe(at + RETURN_GRACE_MS - START_LIMIT_MS);
    expect(missStart(moved, 0, [true, true], late)).toBe(moved);
    expect(missStart(moved, 0, [true, true], at + RETURN_GRACE_MS - 1)).toBe(moved);
    expect(missStart(moved, 0, [true, true], at + RETURN_GRACE_MS).matches[0]).toMatchObject({ winner: 1, decision: 'no-show' });
  });

  it('changes nothing for a rival back with time to spare', () => {
    const edge = late - RETURN_GRACE_MS;
    expect(rivalBack(two, 'b', 1000)).toBe(two);
    expect(rivalBack(two, 'b', edge)).toBe(two);
    expect(rivalBack(two, 'b', edge + 1).matches[0]!.readyAt).toBe(1001);
  });

  it('changes nothing for whoever has to open, the sides swapping in a rematch', () => {
    expect(rivalBack(two, 'a', late - 1)).toBe(two);
    const drawn = play(two, 0, null, [0, 0], 0, 1000);
    expect(rivalBack(drawn, 'b', late - 1)).toBe(drawn);
    expect(rivalBack(drawn, 'a', late - 1).matches[0]!.readyAt).toBe(late - 1 + RETURN_GRACE_MS - START_LIMIT_MS);
  });

  it('changes nothing for whoever has no game ready', () => {
    const three = start(names(3), 1000);
    for (const id of ['z', 'p0']) expect(rivalBack(three, id, late - 1)).toBe(three);
    const end = win(two, 0, 'a');
    for (const id of ['a', 'b']) expect(rivalBack(end, id, late - 1)).toBe(end);
  });
});

describe('stillPlaying', () => {
  const four = start(['a', 'b', 'c', 'd']);
  const playing = (state: KnockoutState): string[] => state.entrants.filter((id) => stillPlaying(state, id));

  it('holds while a match of the player is undecided, third place included', () => {
    expect(playing(four)).toEqual(['a', 'b', 'c', 'd']);
    expect(stillPlaying(four, 'z')).toBe(false);
    const semis = win(win(four, 0, 'a'), 1, 'b');
    expect(playing(semis)).toEqual(['a', 'b', 'c', 'd']);
    expect(playing(win(semis, thirdPlaceMatch(semis)!, 'c'))).toEqual(['a', 'b']);
    expect(playing(finish(semis))).toEqual([]);
  });

  it('ends at once for whoever has no match left', () => {
    expect(playing(win(start(['a', 'b', 'c']), 1, 'b'))).toEqual(['a', 'b']);
  });
});

describe('renewStarts', () => {
  const four = start(['a', 'b', 'c', 'd'], 100);

  it('gives every match still to start its whole time again', () => {
    const renewed = renewStarts(four, [], 500);
    expect(renewed.matches.map((m) => m.readyAt)).toEqual([500, 500, null, null]);
    expect(missStart(renewed, 0, [true, false], 100 + START_LIMIT_MS)).toBe(renewed);
  });

  it('leaves live, decided and unknown matches alone', () => {
    expect(renewStarts(four, [0], 500).matches.map((m) => m.readyAt)).toEqual([100, 500, null, null]);
    const one = play(four, 0, 'a', [0, 0], 0, 200);
    const renewed = renewStarts(one, [], 500);
    expect(renewed.matches[0]).toBe(one.matches[0]);
    expect(renewed.matches.map((m) => m.readyAt)).toEqual([null, 500, null, null]);
    expect(renewStarts(four, [0, 1], 500)).toBe(four);
    const end = finish(four);
    expect(renewStarts(end, [], 500)).toBe(end);
  });
});

describe('readyAt and openingSide', () => {
  const four = start(['a', 'b', 'c', 'd'], 100);

  it('keeps readyAt across other matches and renews it after a draw', () => {
    const one = play(four, 0, 'a', [0, 0], 0, 200);
    expect(one.matches[1]!.readyAt).toBe(100);
    expect(leave(one, 'a', 250).matches[1]!.readyAt).toBe(100);
    const drawn = play(one, 1, null, [0, 0], 0, 300);
    expect(drawn.matches[1]!.readyAt).toBe(300);
    const set = play(drawn, 1, 'b', [0, 0], 1, 400);
    expect(set.matches[finalMatch(set)]!.readyAt).toBe(400);
    expect(set.matches[thirdPlaceMatch(set)!]!.readyAt).toBe(400);
  });

  it('lets whoever has opened fewer games start a new match', () => {
    const state = play(play(four, 0, 'a'), 1, 'c');
    expect(state.matches[finalMatch(state)]!.players).toEqual(['a', 'c']);
    expect(openingSide(state, finalMatch(state))).toBe(1);
    expect(openingSide(state, thirdPlaceMatch(state)!)).toBe(0);
    expect(openingSide(four, 0)).toBe(0);
  });
});

describe('state', () => {
  it('survives a JSON round trip', () => {
    let state = start(names(6), 3);
    state = play(state, readyMatches(state)[0]!, null, [5, 9], 1, 4);
    state = leave(state, 'p0');
    const copy = JSON.parse(JSON.stringify(state)) as KnockoutState;
    expect(copy).toStrictEqual(state);
    expect(knockoutPlacements(finish(freeze(copy)))).toEqual(knockoutPlacements(finish(state)));
  });

  it('counts won matches without byes', () => {
    const end = finish(start(names(3)));
    expect(matchesWon(end, 'p0')).toBe(1);
    expect(matchesWon(end, 'p1')).toBe(1);
    expect(matchesWon(end, 'p2')).toBe(0);
  });

  it('places only those whose matches are over', () => {
    const state = start(names(8));
    expect(knockoutPlacements(state)).toEqual([]);
    const id = readyMatches(state)[0]!;
    const played = win(state, id, state.matches[id]!.players[0]!);
    expect(knockoutPlacements(played)).toEqual([{ id: loserOf(played.matches[id]), place: 5 }]);
  });
});

describe('random tournaments', () => {
  it('always end with valid places under wins, draws, withdrawals and no-shows', () => {
    let seed = 20261222;
    const random = (limit: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * limit);
    };
    for (let run = 0; run < 600; run++) {
      let state = start(names(2 + random(run % 10 === 0 ? 63 : 15)));
      let now = 0;
      for (let step = 0; !knockoutOver(state); step++) {
        if (step > 600) throw new Error(`run ${run} stalled: ${JSON.stringify(state)}`);
        const ready = readyMatches(state);
        expect(ready.length, `run ${run}`).toBeGreaterThan(0);
        const id = ready[random(ready.length)]!;
        const match = state.matches[id]!;
        now += 1000;
        const action = random(10);
        if (action === 0) state = leave(state, state.entrants[random(state.entrants.length)]!, now);
        else if (action === 1) {
          now = match.readyAt! + START_LIMIT_MS;
          state = freeze(missStart(state, id, [random(2) === 0, random(2) === 0], now));
        } else {
          const winner = action < 5 ? null : match.players[random(2)]!;
          state = play(state, id, winner, [random(3), random(3)], random(2) as Side, now);
        }
      }
      expectValidEnd(state);
    }
  });
});

describe('knockout texts', () => {
  const lookup: Lookup = (id) => ({ id, name: id.toUpperCase(), color: '#000', online: true, mine: false });
  const status = (knockout: KnockoutState, me: string, live: number[] = []): string =>
    myStatus({ game: 'Ajedrez', knockout, live: new Set(live), me, lookup });
  const four = start(['a', 'b', 'c', 'd']);

  it('names the rounds', () => {
    expect([1, 2, 4, 8, 16, 32].map(roundName)).toEqual(['Final', 'Semifinales', 'Cuartos de final', 'Octavos de final', 'Dieciseisavos', 'Ronda de 64']);
  });

  it('describes a match', () => {
    const open = four.matches[0]!;
    expect(matchText(four.matches[finalMatch(four)]!, false)).toBe('Por definir');
    expect(matchText(open, false)).toBe('Por empezar');
    expect(matchText(open, true)).toBe('En juego');
    const drawn = play(four, 0, null);
    expect(matchText(drawn.matches[0]!, false)).toBe('Tablas: falta la revancha');
    expect(matchText(drawn.matches[0]!, true)).toBe('Revancha en juego');
    expect(matchText(win(four, 0, 'a').matches[0]!, false)).toBe('Terminada');
    expect(matchText(win(drawn, 0, 'a').matches[0]!, false)).toBe('Decidida en la revancha');
    expect(matchText(play(drawn, 0, null, [1, 2]).matches[0]!, false)).toBe('Dos tablas: pasa quien usó menos tiempo');
    expect(matchText(play(drawn, 0, null).matches[0]!, false)).toBe('Dos tablas y mismo tiempo: decide el sorteo');
    expect(matchText(leave(four, 'a').matches[0]!, false)).toBe('Decidida por abandono');
    expect(matchText(missStart(four, 0, [true, false], START_LIMIT_MS).matches[0]!, false)).toBe('Decidida: no empezó a tiempo');
    expect(matchText(start(['a', 'b', 'c']).matches[0]!, false)).toBe('Pasa directo');
  });

  it('tells each player where they stand', () => {
    expect(status(four, 'z')).toBe('');
    expect(status(four, 'a')).toBe('Te toca jugar con D.');
    expect(status(four, 'd', [readyMatchOf(four, 'd')!])).toBe('Estás jugando con A.');
    const one = win(four, 0, 'a');
    expect(status(one, 'a')).toBe('Sigues en juego: espera a tu próximo rival.');
    expect(status(one, 'd')).toBe('Sigues en juego: espera a tu próximo rival.');
    expect(status(leave(one, 'a'), 'a')).toBe('Abandonaste la eliminatoria.');
    const semis = win(one, 1, 'b');
    const third = win(semis, thirdPlaceMatch(semis)!, 'c');
    expect(status(third, 'c')).toBe('Quedaste en 3.º lugar. Puedes mirar las otras partidas.');
    expect(status(third, 'd')).toBe('Quedaste en 4.º lugar. Puedes mirar las otras partidas.');
    expect(status(win(semis, finalMatch(semis), 'a'), 'b')).toBe('Quedaste en 2.º lugar. Puedes mirar las otras partidas.');
    const end = win(third, finalMatch(third), 'a');
    expect(status(end, 'a')).toBe('¡Ganaste la eliminatoria!');
    expect(status(end, 'b')).toBe('');
    expect(status(end, 'c')).toBe('');
  });

  it('tells third place while the final of three is still on', () => {
    const state = win(start(['a', 'b', 'c']), 1, 'b');
    expect(isReady(state.matches[finalMatch(state)])).toBe(true);
    expect(status(state, 'c')).toBe('Quedaste en 3.º lugar. Puedes mirar las otras partidas.');
  });
});
