import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalMatch, knockoutOver, knockoutPlacements, thirdPlaceMatch } from '../src/shared/competition/knockout';
import { podium } from '../src/shared/competition/podium';
import { raceStandings } from '../src/shared/competition/race';
import { parseClientMessage, type PublicState } from '../src/shared/protocol';
import { act, bracket, cup, finishGame, mateGame, plies, resignGame, room, seatsOf, type Cup } from './competition-games';
import { FOOLS_MATE, duelState, duelTable, playDuel, rejected, reviewsStored } from './duel-games';
import { wait, type Client } from './helpers';
import { Rig, lastState, play, quit, squareBoard, startAttempt } from './rig';
import { squareSolution } from './solvers';

describe('competition messages', () => {
  const parse = (msg: unknown) => parseClientMessage(JSON.stringify(msg));

  it('takes compete only for games that race or knock out', () => {
    for (const game of ['knight-tour', 'magic-square', 'checkers', 'chess']) {
      expect(parse({ t: 'compete', game, extra: 1 })).toEqual({ t: 'compete', game });
    }
    for (const game of ['three-in-a-row', 'go', '', 1, null, undefined, ['chess']]) expect(parse({ t: 'compete', game })).toBeNull();
  });

  it('takes watch with an integer from zero', () => {
    for (const match of [0, 1, 62]) expect(parse({ t: 'watch', match, extra: 1 })).toEqual({ t: 'watch', match });
    for (const match of [-1, 0.5, '0', null, undefined, [0]]) expect(parse({ t: 'watch', match })).toBeNull();
    expect(parseClientMessage('{"t":"watch","match":1e999}')).toBeNull();
  });

  it('takes the round of a move only as an integer', () => {
    expect(parse({ t: 'move', move: 'e2e4' })).toStrictEqual({ t: 'move', move: 'e2e4' });
    for (const round of [1, 7]) expect(parse({ t: 'move', move: 'e2e4', round })).toStrictEqual({ t: 'move', move: 'e2e4', round });
    for (const round of [0.5, '3', null, [1], {}]) expect(parse({ t: 'move', move: 'e2e4', round })).toBeNull();
    expect(parseClientMessage('{"t":"move","move":"e2e4","round":1e999}')).toBeNull();
  });

  it('takes close and withdraw, dropping extra fields', () => {
    expect(parse({ t: 'close', match: 3 })).toEqual({ t: 'close' });
    expect(parse({ t: 'withdraw', id: 'x' })).toEqual({ t: 'withdraw' });
    for (const bad of [{ t: 'Close' }, { t: 'withdraw ' }, { t: ['close'] }, ['close'], 'close']) expect(parse(bad)).toBeNull();
  });
});

let rig: Rig;

beforeAll(async () => {
  rig = await new Rig().start();
});

afterAll(async () => {
  await rig?.stop();
});

const newRoom = (size: number) => room(rig.room.origin, rig.open, size);
const newCup = (size: number) => cup(rig.room.origin, rig.open, size);

async function race(size: number): Promise<Cup> {
  return cup(rig.room.origin, rig.open, size, 'magic-square');
}

const closed = (s: PublicState): boolean => s.competition?.format === 'race' && s.competition.closed;
const standings = (s: PublicState) => raceStandings('magic-square', s.trial!.attempts).map(({ run, place }) => [run.playerId, place]);
const ids = (clients: readonly Client[]) => clients.map((c) => c.playerId).sort();
// Comfortably past the seat grace of the test worker.
const PAST_GRACE_MS = 500;

async function fakeAnswers(verdict: 'ok' | 'reject'): Promise<void> {
  await fetch(`${rig.fake.origin}/_config`, { method: 'POST', body: JSON.stringify({ body: { verdict, reasons: [] } }) });
}

describe('out of place', () => {
  it('rejects what only the host, a player of a match or an entrant may do', async () => {
    const { code, players } = await newRoom(1);
    const [a] = players as [Client];
    await rejected(a, { t: 'compete', game: 'magic-square' }, 'too-few-players');
    await rejected(a, { t: 'compete', game: 'chess' }, 'too-few-players');
    const b = await rig.join(code, 'Bob');
    await rejected(b, { t: 'compete', game: 'chess' }, 'not-host');
    await rejected(b, { t: 'close' }, 'not-host');
    await rejected(a, { t: 'close' }, 'competition-over');
    await rejected(a, { t: 'withdraw' }, 'not-in-competition');
    await rejected(a, { t: 'watch', match: 0 }, 'no-match');

    await act(a, { t: 'compete', game: 'chess' }, [a, b], (s) => s.competition !== null);
    const w = await rig.join(code, 'Watcher');
    await rejected(a, { t: 'compete', game: 'chess' }, 'game-in-progress');
    await rejected(a, { t: 'compete', game: 'magic-square' }, 'game-in-progress');
    await rejected(a, { t: 'pick', game: 'magic-square' }, 'game-in-progress');
    await rejected(a, { t: 'reset' }, 'game-in-progress');
    await rejected(w, { t: 'sit' }, 'game-in-progress');
    await rejected(b, { t: 'close' }, 'not-host');
    await rejected(w, { t: 'withdraw' }, 'not-in-competition');
    await rejected(w, { t: 'move', move: 'e2e4' }, 'no-match');
    await rejected(w, { t: 'watch', match: 1 }, 'no-match');
    await act(a, { t: 'close' }, [a, b, w], (s) => s.competition === null);
    await rejected(a, { t: 'close' }, 'competition-over');
    await rejected(a, { t: 'withdraw' }, 'not-in-competition');

    await act(a, { t: 'compete', game: 'magic-square' }, [a, b, w], (s) => s.competition?.format === 'race');
    await startAttempt(a);
    await rejected(a, { t: 'compete', game: 'magic-square' }, 'game-in-progress');
    await rejected(a, { t: 'compete', game: 'chess' }, 'game-in-progress');
    await rejected(a, { t: 'withdraw' }, 'not-in-competition');
    await rejected(a, { t: 'watch', match: 0 }, 'no-match');
    await rejected(b, { t: 'move', move: { cell: 0, value: 1 } }, 'no-attempt');
    await rejected(b, { t: 'close' }, 'not-host');
  });

  it('does not open another competition over a race with entrants still to play', async () => {
    const { players } = await race(3);
    const [a] = players as [Client, Client, Client];
    await startAttempt(a);
    await quit(a);
    const before = a.messages.length;
    a.send({ t: 'compete', game: 'magic-square' });
    await a.sync();
    expect(a.messages.slice(before).filter((m) => m.t === 'rejected')).toEqual([{ t: 'rejected', reason: 'game-in-progress' }]);
  });
});

describe('race', () => {
  it('waits for everyone, ranks them and stays closed', async () => {
    const { code, players } = await race(3);
    const [a, b, c] = players as [Client, Client, Client];
    expect(lastState(a).competition).toEqual({ format: 'race', entrants: expect.any(Array), closed: false });
    expect([...(lastState(a).competition as { entrants: string[] }).entrants].sort()).toEqual(ids(players));

    const mine = squareBoard(await startAttempt(a));
    await startAttempt(b);
    await startAttempt(c);
    const solution = squareSolution(mine.cells, mine.fixed);
    const fill = (cells: number[]) => cells.filter((cell) => !mine.fixed.includes(cell)).map((cell) => ({ cell, value: solution[cell]! }));
    await play(a, fill(solution.map((_, i) => i)));
    await play(b, fill([0, 1, 2]));
    await quit(b);
    await c.sync();
    expect(lastState(c).trial!.attempts.map((x) => x.status)).toEqual(['won', 'quit', 'playing']);
    expect(closed(lastState(c))).toBe(false);

    const end = await act(c, { t: 'quit' }, players, closed);
    expect(standings(end)).toEqual([
      [a.playerId, 1],
      [b.playerId, 2],
      [c.playerId, 3],
    ]);
    expect(end.trial!.attempts.map((x) => [x.reach, x.goal])).toEqual([
      [8, 8],
      [1, 8],
      [0, 8],
    ]);
    await rejected(a, { t: 'close' }, 'competition-over');
    await rejected(b, { t: 'start' }, 'competition-over');
    const late = await rig.join(code, 'Late');
    expect(closed(lastState(late))).toBe(true);
    await rejected(late, { t: 'start' }, 'competition-over');
    await late.sync();
    expect(closed(lastState(late))).toBe(true);
    expect(lastState(late).trial!.attempts).toHaveLength(3);
  });

  it('does not stay open for an entrant who left without starting', async () => {
    const { code, players } = await race(3);
    const [a, b, c] = players as [Client, Client, Client];
    await startAttempt(a);
    await quit(a);
    await startAttempt(b);
    const gone = a.nextState((s) => s.players.some((p) => p.id === c.playerId && !p.online));
    await c.close();
    expect(closed(await gone)).toBe(false);
    await quit(b);
    await wait(PAST_GRACE_MS);
    a.send({ t: 'flag' });
    await a.sync();
    expect(closed(lastState(a))).toBe(true);
    const back = await rig.join(code, 'P2', c.token);
    expect(closed(lastState(back))).toBe(true);
    await rejected(back, { t: 'start' }, 'competition-over');

    const other = await race(3);
    const [d, e, f] = other.players as [Client, Client, Client];
    for (const x of [d, e]) {
      await startAttempt(x);
      await quit(x);
    }
    const left = d.nextState((s) => s.players.some((p) => p.id === f.playerId && !p.online));
    await f.close();
    expect(closed(await left)).toBe(false);
    await wait(PAST_GRACE_MS);
    await act(d, { t: 'flag' }, [d, e], closed);
  });

  it('closes early with whoever took part and is called off when nobody did', async () => {
    const { players } = await race(3);
    const [a, b, c] = players as [Client, Client, Client];
    await startAttempt(a);
    await startAttempt(b);
    await quit(b);
    const end = await act(a, { t: 'close' }, players, closed);
    expect(end.trial!.attempts.map((x) => [x.playerId, x.status])).toEqual([
      [a.playerId, 'quit'],
      [b.playerId, 'quit'],
    ]);
    await rejected(c, { t: 'start' }, 'competition-over');
    await rejected(a, { t: 'move', move: { cell: 0, value: 1 } }, 'game-over');

    const round = end.trial!.round;
    await act(a, { t: 'compete', game: 'magic-square' }, players, (s) => s.trial!.round === round + 1);
    const off = await act(a, { t: 'close' }, players, (s) => s.competition === null);
    expect(off.trial).toMatchObject({ round: round + 2, attempts: [] });
    await rejected(a, { t: 'close' }, 'competition-over');
    await startAttempt(c);
  });

  it('gives no place to an attempt the anticheat rejected', async () => {
    const { players } = await race(2);
    const [a, b] = players as [Client, Client];
    await fakeAnswers('reject');
    try {
      await startAttempt(a);
      const voided = b.nextState((s) => s.trial!.attempts.some((x) => x.voided));
      await quit(a);
      await voided;
    } finally {
      await fakeAnswers('ok');
    }
    await startAttempt(b);
    const end = await act(b, { t: 'quit' }, players, closed);
    expect(standings(end)).toEqual([
      [b.playerId, 1],
      [a.playerId, null],
    ]);
  });
});

describe('a move sent for a game already over', () => {
  it('does not open the rematch', async () => {
    const { players } = await newCup(2);
    const [a, b] = players as [Client, Client];
    const first = lastState(a).duel!.round;
    const seats = seatsOf(players, 0);
    await plies(players, 0, ['e2e4']);
    await act(seats[0], { t: 'draw' }, players, (s) => s.duel?.drawOffer === 0);
    await finishGame(players, 0, seats[1], { t: 'draw' });
    const [opener] = seatsOf(players, 0);

    await rejected(opener, { t: 'move', move: 'e2e4', round: first }, 'game-over');
    await opener.sync();
    expect(lastState(a)).toMatchObject({ competition: { live: [] }, duel: { plies: 0 } });
    expect(lastState(b).duel!.plies).toBe(0);
    const round = lastState(opener).duel!.round;
    await act(opener, { t: 'move', move: 'e2e4', round }, players, (s) => s.duel?.plies === 1);
  });

  it('does not open the next match', async () => {
    const { players } = await newCup(4);
    const winner = seatsOf(players, 0)[0];
    const old = lastState(winner).duel!.round;
    await resignGame(players, 1, seatsOf(players, 1)[1]);
    const semis = bracket(await resignGame(players, 0, seatsOf(players, 0)[1]));
    expect(seatsOf(players, finalMatch(semis))[0]).toBe(winner);
    const round = lastState(winner).duel!.round;
    expect(round).toBeGreaterThan(old);

    await rejected(winner, { t: 'move', move: 'e2e4', round: old }, 'game-over');
    await winner.sync();
    expect(lastState(winner)).toMatchObject({ competition: { live: [] }, duel: { round, plies: 0 } });
    await act(winner, { t: 'move', move: 'e2e4', round }, [winner], (s) => s.duel?.plies === 1);
  });

  it.each([true, false])('does not open the next game for two, with its round sent: %s', async (sendsRound) => {
    const table = await duelTable(rig.room.origin, 'chess', rig.open);
    const [a, b] = table.players;
    await playDuel(table, ['e2e4']);
    const ended = await duelState(a, { t: 'quit' }, (d) => d.outcome !== null);
    const again = await duelState(a, { t: 'reset' }, (d) => d.outcome === null);
    expect(again.round).toBeGreaterThan(ended.round);
    const opener = again.players[0] === a.playerId ? a : b;

    await rejected(opener, { t: 'move', move: 'e2e4', round: ended.round }, 'game-over');
    await opener.sync();
    expect(lastState(opener).duel).toMatchObject({ round: again.round, plies: 0 });
    const move = { t: 'move', move: 'e2e4', ...(sendsRound ? { round: again.round } : {}) };
    await duelState(opener, move, (d) => d.plies === 1);
  });
});

describe('knockout', () => {
  it('plays a lone final through a draw and a rematch, then opens another', async () => {
    const { code, players } = await newCup(2);
    const [a, b] = players as [Client, Client];
    const opening = lastState(a);
    expect(opening).toMatchObject({ board: null, trial: null, competition: { format: 'knockout', live: [], match: 0 } });
    expect(bracket(opening).matches).toHaveLength(1);
    expect(lastState(b).duel).toEqual(opening.duel);
    const seats = seatsOf(players, 0);
    expect(ids(seats)).toEqual(ids(players));

    await plies(players, 0, ['e2e4']);
    expect(lastState(a).competition).toMatchObject({ live: [0] });
    await act(seats[0], { t: 'draw' }, players, (s) => s.duel?.drawOffer === 0);
    const drawn = await finishGame(players, 0, seats[1], { t: 'draw' });
    expect(bracket(drawn).matches[0]).toMatchObject({ winner: null, games: [{ winner: null, reason: 'agreement' }] });
    expect(drawn.competition).toMatchObject({ live: [], match: 0 });
    expect(drawn.duel).toMatchObject({ round: opening.duel!.round + 1, players: [seats[1].playerId, seats[0].playerId], plies: 0, outcome: null });
    expect(seatsOf(players, 0)).toEqual([seats[1], seats[0]]);

    const end = await mateGame(players, 0);
    expect(knockoutOver(bracket(end))).toBe(true);
    expect(knockoutPlacements(bracket(end))).toEqual([
      { id: seats[0].playerId, place: 1 },
      { id: seats[1].playerId, place: 2 },
    ]);
    for (const c of players) expect(lastState(c).duel!.outcome).toEqual({ kind: 'win', seat: 1, reason: 'checkmate' });
    const reviewed = await rig.requestsFor(code, 4);
    expect(new Set(reviewed.map((r) => r.attemptId)).size).toBe(4);
    expect(new Set(reviewed.map((r) => r.attemptId.split('.')[1])).size).toBe(2);

    await rejected(a, { t: 'move', move: 'e2e4' }, 'no-match');
    await rejected(a, { t: 'withdraw' }, 'competition-over');
    await rejected(a, { t: 'close' }, 'competition-over');
    await rejected(b, { t: 'quit' }, 'not-started');

    const again = await act(a, { t: 'compete', game: 'chess' }, players, (s) => s.competition !== null && !knockoutOver(bracket(s)));
    expect(bracket(again).matches[0]).toMatchObject({ games: [], winner: null });
    expect(again.duel).toMatchObject({ plies: 0, outcome: null });
    expect(again.duel!.round).toBeGreaterThan(end.duel!.round);
    expect(knockoutOver(bracket(await resignGame(players, 0, a)))).toBe(true);
    await rig.requestsFor(code, 6);
    // Picking the same game is what leaves the bracket behind and frees the two seats.
    await act(a, { t: 'pick', game: 'chess' }, players, (s) => s.game === 'chess' && s.competition === null);
  });

  it('passes a bye on, leaves third place without a match and follows each player', async () => {
    const { code, players } = await newCup(3);
    const opening = bracket(lastState(players[0]!));
    expect(opening.matches).toHaveLength(4);
    expect(opening.matches[0]).toMatchObject({ decision: 'bye', games: [] });
    const semi = seatsOf(players, 1);
    const idle = players.find((c) => !semi.includes(c))!;
    await idle.sync();
    expect(lastState(idle)).toMatchObject({ duel: null, competition: { match: null } });
    for (const match of [0, 2, 3, 4]) await rejected(idle, { t: 'watch', match }, 'no-match');
    await rejected(idle, { t: 'move', move: 'e2e4' }, 'no-match');
    const watched = await act(idle, { t: 'watch', match: 1 }, [idle], (s) => s.duel !== null);
    expect(watched).toMatchObject({ competition: { match: 1 }, duel: { players: semi.map((c) => c.playerId) } });

    const [loser, winner] = semi;
    const decided = await mateGame(players, 1);
    const state = bracket(decided);
    expect(ids([winner, idle])).toEqual([...state.matches[2]!.players].sort());
    expect(state.matches[thirdPlaceMatch(state)!]).toMatchObject({ decision: 'bye', games: [] });
    for (const c of [winner, idle]) expect(lastState(c)).toMatchObject({ competition: { match: 2 }, duel: { plies: 0, outcome: null } });
    expect(lastState(loser)).toMatchObject({ competition: { match: 1 }, duel: { outcome: { kind: 'win', seat: 1 } } });
    await rejected(loser, { t: 'move', move: 'e2e4' }, 'no-match');
    const unchanged = await act(loser, { t: 'withdraw' }, [loser], () => true);
    expect(bracket(unchanged)).toEqual(state);

    const end = bracket(await resignGame(players, finalMatch(state), idle));
    expect(knockoutOver(end)).toBe(true);
    expect(knockoutPlacements(end)).toEqual([
      { id: winner.playerId, place: 1 },
      { id: idle.playerId, place: 2 },
      { id: loser.playerId, place: 3 },
    ]);
    await rig.requestsFor(code, 4);
  });

  it('keeps parallel matches apart and lets a player leave in the middle of one', async () => {
    const { code, players } = await newCup(4);
    const w = await rig.join(code, 'Watcher');
    expect(lastState(w)).toMatchObject({ duel: null, competition: { match: null, live: [] } });
    const one = seatsOf(players, 0);
    const two = seatsOf(players, 1);
    expect(ids([...one, ...two])).toEqual(ids(players));
    await plies(players, 0, ['e2e4']);
    await plies(players, 1, ['d2d4']);
    await act(w, { t: 'watch', match: 0 }, [w], (s) => s.duel !== null);

    const everyone = [...players, w];
    const count = (c: Client) => c.messages.filter((m) => m.t === 'state').length;
    const reached = async (sender: Client, move: string, viewers: Client[]) => {
      await Promise.all(everyone.map((c) => c.sync()));
      const before = everyone.map(count);
      await act(sender, { t: 'move', move }, viewers, (s) => s.duel?.plies === 2);
      await Promise.all(everyone.map((c) => c.sync()));
      expect(everyone.map((c, i) => count(c) - before[i]!)).toEqual(everyone.map((c) => (viewers.includes(c) ? 1 : 0)));
    };
    await reached(one[1], 'e7e5', [...one, w]);
    await reached(two[1], 'd7d5', [...two]);
    for (const c of one) expect(lastState(c)).toMatchObject({ competition: { match: 0 }, duel: { players: one.map((x) => x.playerId), recent: ['e4', 'e5'] } });
    for (const c of two) expect(lastState(c)).toMatchObject({ competition: { match: 1 }, duel: { players: two.map((x) => x.playerId), recent: ['d4', 'd5'] } });
    expect(lastState(w).duel).toEqual({ ...lastState(one[0]).duel, clock: expect.any(Object) });

    const [quitter, stayer] = two;
    const left = await finishGame(players, 1, quitter, { t: 'withdraw' });
    expect(bracket(left).withdrawn).toEqual([quitter.playerId]);
    expect(bracket(left).matches[1]).toMatchObject({ winner: 1, games: [{ reason: 'resign' }] });
    expect(left.competition).toMatchObject({ live: [0] });
    await rejected(quitter, { t: 'withdraw' }, 'not-in-competition');
    expect(lastState(one[0]).duel).toMatchObject({ plies: 2, outcome: null });

    const [loser, winner] = one;
    const semis = bracket(await finishGame(players, 0, loser, { t: 'quit' }));
    const third = thirdPlaceMatch(semis)!;
    expect(semis.matches[third]).toMatchObject({ decision: 'withdrawal', games: [] });
    expect(ids([winner, stayer])).toEqual([...semis.matches[finalMatch(semis)]!.players].sort());
    const end = bracket(await resignGame(players, finalMatch(semis), stayer));
    expect(knockoutOver(end)).toBe(true);
    expect(knockoutPlacements(end)).toEqual([
      { id: winner.playerId, place: 1 },
      { id: stayer.playerId, place: 2 },
      { id: loser.playerId, place: 3 },
      { id: quitter.playerId, place: 4 },
    ]);
    const reviewed = await rig.requestsFor(code, 6);
    expect(new Set(reviewed.map((r) => r.attemptId)).size).toBe(6);
  });

  it('is called off by the host, leaving the room free to play something else', async () => {
    const { players } = await newCup(4);
    const [host] = players as [Client];
    const one = seatsOf(players, 0);
    const two = seatsOf(players, 1);
    await plies(players, 0, ['e2e4', 'e7e5']);
    const left = await act(two[0], { t: 'withdraw' }, players, (s) => bracket(s).matches[1]!.winner !== null);
    expect(bracket(left).matches[1]).toMatchObject({ winner: 1, decision: 'withdrawal', games: [] });
    for (const c of players) await rejected(c, { t: 'sit' }, 'game-in-progress');
    await rejected(host, { t: 'pick', game: 'checkers' }, 'game-in-progress');

    const off = await act(host, { t: 'close' }, players, (s) => s.competition === null);
    expect(off).toMatchObject({ game: 'chess', seats: [null, null], duel: { players: [null, null], plies: 0, outcome: null } });
    await rejected(one[0], { t: 'quit' }, 'not-started');
    await act(host, { t: 'pick', game: 'checkers' }, players, (s) => s.game === 'checkers');
    await act(one[0], { t: 'sit' }, players, (s) => s.seats[0] === one[0].playerId);
    await act(one[1], { t: 'sit' }, players, (s) => s.seats[1] === one[1].playerId);
    const moved = await act(one[0], { t: 'move', move: 'c3-d4' }, players, (s) => s.duel?.plies === 1);
    expect(moved.competition).toBeNull();
  });
});

describe('a room restart', () => {
  it('keeps a knockout, a race and a match nobody opened', async () => {
    const big = await newCup(4);
    const small = await newCup(2);
    const runners = await race(3);
    const [a, b] = runners.players as [Client, Client, Client];

    await mateGame(big.players, 0);
    const semi = seatsOf(big.players, 1);
    await plies(big.players, 1, ['e2e4', 'e7e5', 'g1f3']);

    await startAttempt(a);
    await quit(a);
    const board = squareBoard(await startAttempt(b));
    const free = [0, 1, 2].filter((cell) => !board.fixed.includes(cell));
    await play(b, free.map((cell) => ({ cell, value: cell + 1 })));
    await b.sync();
    const mine = lastState(b).trial!.mine;

    // Whoever leaves writes their buffered moves, so their rooms keep every one.
    const watcher = big.players.find((x) => !semi.includes(x))!;
    for (const leaver of semi) {
      const gone = watcher.nextState((s) => s.players.some((p) => p.id === leaver.playerId && !p.online));
      await leaver.close();
      await gone;
    }
    const gone = a.nextState((s) => s.players.some((p) => p.id === b.playerId && !p.online));
    await b.close();
    await gone;
    await act(watcher, { t: 'watch', match: 1 }, [watcher], (s) => s.duel !== null);
    const before = lastState(watcher);
    const unopened = bracket(lastState(small.players[0]!)).matches[0]!.readyAt!;

    await Promise.all(rig.open.map((x) => x.close()));
    await rig.restartRoom();
    const restartedAt = Date.now();
    const rejoin = async (made: Cup) => {
      const back: Client[] = [];
      for (const [i, old] of made.players.entries()) back.push(await rig.join(made.code, `P${i}`, old.token));
      return { code: made.code, players: back };
    };

    const idle = await rejoin(small);
    const reopened = bracket(lastState(idle.players[0]!)).matches[0]!.readyAt!;
    expect(reopened).toBeGreaterThan(unopened);
    expect(reopened).toBeGreaterThanOrEqual(restartedAt - 1000);

    const again = await rejoin(big);
    expect(bracket(lastState(again.players[0]!))).toEqual(bracket(before));
    const same = seatsOf(again.players, 1);
    expect(same.map((x) => x.playerId)).toEqual(semi.map((x) => x.playerId));
    for (const x of same) {
      expect(lastState(x).duel).toMatchObject({ round: before.duel!.round, plies: 3, recent: before.duel!.recent, board: before.duel!.board, outcome: null });
    }
    await finishGame(again.players, 1, same[1], { t: 'quit' });
    const ready = bracket(lastState(again.players[0]!));
    await resignGame(again.players, finalMatch(ready), seatsOf(again.players, finalMatch(ready))[0]);
    const end = bracket(await resignGame(again.players, thirdPlaceMatch(ready)!, seatsOf(again.players, thirdPlaceMatch(ready)!)[0]));
    expect(knockoutOver(end)).toBe(true);
    const result = podium(knockoutPlacements(end));
    expect(result.steps.map((s) => [s.place, s.ids.length])).toEqual([[1, 1], [2, 1], [3, 1]]);
    expect(knockoutPlacements(end).map((p) => p.id).sort()).toEqual(ids(again.players));

    const back = await rejoin(runners);
    const [a2, b2, c2] = back.players as [Client, Client, Client];
    const running = lastState(c2);
    expect(closed(running)).toBe(false);
    expect(running.trial!.attempts.map((x) => [x.playerId, x.status])).toEqual([
      [a.playerId, 'quit'],
      [b.playerId, 'playing'],
    ]);
    expect(lastState(b2).trial!.mine).toEqual(mine);
    await act(b2, { t: 'quit' }, back.players, (s) => s.trial!.attempts[1]!.status === 'quit');
    await startAttempt(c2);
    await act(c2, { t: 'quit' }, [a2, b2, c2], closed);
  });
});

describe('an entrant who drops before starting', () => {
  const grace = 5000;
  let patient: Rig;

  beforeAll(async () => {
    patient = await new Rig({ seatGraceMs: grace }).start();
  });

  afterAll(async () => {
    await patient?.stop();
  });

  // Everyone but the last has played.
  async function pendingRace() {
    const made = await cup(patient.room.origin, patient.open, 3, 'magic-square');
    const [a, b, c] = made.players as [Client, Client, Client];
    for (const x of [a, b]) {
      await startAttempt(x);
      await quit(x);
    }
    await reviewsStored(patient.room.origin, made.code, 2);
    return { code: made.code, watcher: a, pending: c };
  }

  async function stillOpen(watcher: Client): Promise<void> {
    watcher.send({ t: 'flag' });
    await watcher.sync();
    expect(closed(lastState(watcher))).toBe(false);
  }

  it('can still start after coming back within the grace', async () => {
    const { code, watcher, pending } = await pendingRace();
    const gone = watcher.nextState((s) => s.players.some((p) => p.id === pending.playerId && !p.online));
    await pending.close();
    expect(closed(await gone)).toBe(false);
    await stillOpen(watcher);
    const back = await patient.join(code, 'P2', pending.token);
    expect(closed(lastState(back))).toBe(false);
    await startAttempt(back);
  });

  it('keeps the turn for the grace when the room restarts and somebody else returns first', async () => {
    const returns = await pendingRace();
    const stays = await pendingRace();
    // The restart drops the sockets still open: nobody here closes theirs first.
    await patient.restartRoom();

    const slept = await patient.writes(returns.code);
    const first = await patient.join(returns.code, 'P0', returns.watcher.token);
    await stillOpen(first);
    const held = await patient.writes(returns.code);
    const back = await patient.join(returns.code, 'P2', returns.pending.token);
    const returned = await patient.writes(returns.code);
    console.info(`rows written to hold a pending entrant after a restart: ${held - slept}, to come back: ${returned - held}`);
    expect([held - slept, returned - held]).toEqual([1, 1]);
    await startAttempt(back);

    const alone = await patient.join(stays.code, 'P0', stays.watcher.token);
    await stillOpen(alone);
    await wait(grace + 500);
    await act(alone, { t: 'flag' }, [alone], closed);
  }, 30_000);
});

describe('a knockout with a short clock', () => {
  const limit = 1500;
  let quick: Rig;

  beforeAll(async () => {
    quick = await new Rig({ duelClockMs: limit }).start();
  });

  afterAll(async () => {
    await quick?.stop();
  });

  it('sends the rival on when a flag falls and gives the next game its whole time', async () => {
    const { players } = await cup(quick.room.origin, quick.open, 3);
    const semi = seatsOf(players, 1);
    const idle = players.find((c) => !semi.includes(c))!;
    const movedAt = Date.now();
    await plies(players, 1, FOOLS_MATE.slice(0, 1));
    // Well past the deadline, so a next match timed from the flag itself would show.
    await wait(limit + 1000);
    const flagged = await finishGame(players, 1, idle, { t: 'flag' });
    const state = bracket(flagged);
    expect(state.matches[1]).toMatchObject({ decision: 'game', games: [{ reason: 'time' }] });
    expect(state.matches[1]!.players[state.matches[1]!.winner!]).toBe(semi[0].playerId);
    const final = state.matches[finalMatch(state)]!;
    expect([...final.players].sort()).toEqual(ids([semi[0], idle]));
    expect(final.readyAt).toBeGreaterThanOrEqual(movedAt + limit + 900);
    expect(Math.abs(flagged.now - final.readyAt!)).toBeLessThan(500);
    for (const c of [semi[0], idle]) {
      expect(lastState(c).duel).toMatchObject({ plies: 0, clock: { limitMs: limit, leftMs: [limit, limit], running: false }, outcome: null });
    }

    const seats = seatsOf(players, finalMatch(state));
    await plies(players, finalMatch(state), ['e2e4']);
    expect(lastState(seats[1]).duel!.clock.leftMs[1]).toBeGreaterThan(limit - 500);
    await wait(limit + 200);
    const end = bracket(await finishGame(players, finalMatch(state), seats[1], { t: 'flag' }));
    expect(knockoutOver(end)).toBe(true);
    expect(knockoutPlacements(end)[0]).toEqual({ id: seats[0].playerId, place: 1 });
  });
});
