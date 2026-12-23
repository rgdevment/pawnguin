import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Lookup } from '../src/client/views/competitors';
import { leadersText, markText } from '../src/client/views/group-marks';
import { groupMarks, marksFor, type FinishedRow } from '../src/server/group-marks';
import { KNIGHT_TOUR_ID, formatKnightSeed, squareName } from '../src/shared/games/knight-tour';
import { MAGIC_SQUARE_ID } from '../src/shared/games/magic-square';
import { replayTrial, trialScore } from '../src/shared/games/trials';
import type { GroupMark, PublicState, SizeMarks } from '../src/shared/protocol';
import { act, room } from './competition-games';
import { reviewsStored } from './duel-games';
import { wait, type Client } from './helpers';
import { Rig, lastState, play, squareBoard, startAttempt } from './rig';
import { knightTour, squareSolution, stuckPath } from './solvers';

const STARTED = 1_000_000;

const row = (playerId: string, seed: string, status: string, codes: string[], timeMs: number): FinishedRow => ({
  player_id: playerId,
  seed,
  started_at: STARTED,
  status,
  log: JSON.stringify(codes.map((code, i) => [code, i === codes.length - 1 ? STARTED + timeMs : STARTED])),
});

const knightSeed = (size: number) => formatKnightSeed({ size, start: 0 });
const codesOf = (path: number[], size: number) => path.slice(1).map((square) => squareName(square, size));
const jumps = (size: number, n: number) => codesOf(knightTour(size, 0)!, size).slice(0, n);
const tour = (playerId: string, size: number, n: number, timeMs: number) =>
  row(playerId, knightSeed(size), n === size * size - 1 ? 'won' : 'quit', jumps(size, n), timeMs);
const square = (playerId: string, status: string, timeMs: number, seed = '3') => row(playerId, seed, status, ['0=1'], timeMs);

const mark = (playerId: string, place: number, won: boolean, score: number | null, timeMs: number): GroupMark => ({
  playerId,
  place,
  won,
  score,
  timeMs,
});

describe('groupMarks', () => {
  it("keeps each player's best: finishing, then squares, then time", () => {
    const attempts = [
      tour('won-slow', 5, 24, 90_000),
      tour('won-slow', 5, 20, 1000),
      tour('won-fast', 5, 10, 500),
      tour('won-fast', 5, 24, 80_000),
      tour('far', 5, 12, 100),
      tour('far', 5, 15, 9000),
      tour('near', 5, 12, 8000),
      tour('near', 5, 12, 7000),
    ];
    const marks = [
      mark('won-fast', 1, true, 25, 80_000),
      mark('won-slow', 2, true, 25, 90_000),
      mark('far', 3, false, 16, 9000),
      mark('near', 4, false, 13, 7000),
    ];
    expect(groupMarks(KNIGHT_TOUR_ID, attempts)).toEqual([{ size: 5, marks }]);
    expect(groupMarks(KNIGHT_TOUR_ID, [...attempts].reverse())).toEqual([{ size: 5, marks }]);
  });

  it('shares a place between equal marks and skips the next one', () => {
    const [of] = groupMarks(MAGIC_SQUARE_ID, [square('c', 'won', 5001), square('a', 'won', 5000), square('b', 'won', 5000)]);
    expect(of!.marks.map((m) => [m.playerId, m.place])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
    ]);
  });

  it('keeps the sizes apart, smallest first', () => {
    const attempts = [tour('a', 8, 5, 100), tour('a', 5, 6, 200), tour('b', 6, 7, 300), tour('a', 6, 3, 400)];
    expect(groupMarks(KNIGHT_TOUR_ID, attempts)).toEqual([
      { size: 5, marks: [mark('a', 1, false, 7, 200)] },
      { size: 6, marks: [mark('b', 1, false, 8, 300), mark('a', 2, false, 4, 400)] },
      { size: 8, marks: [mark('a', 1, false, 6, 100)] },
    ]);
    expect(groupMarks(MAGIC_SQUARE_ID, [square('a', 'won', 10, '4'), square('a', 'won', 20)]).map((of) => of.size)).toEqual([3, 4]);
  });

  it('leaves no mark for an unsolved magic square or for giving up before a move', () => {
    expect(groupMarks(MAGIC_SQUARE_ID, [square('a', 'quit', 5000), row('b', '3', 'quit', [], 0)])).toEqual([]);
    expect(groupMarks(KNIGHT_TOUR_ID, [row('a', knightSeed(5), 'quit', [], 0)])).toEqual([]);
    expect(groupMarks(MAGIC_SQUARE_ID, [square('a', 'won', 9000), square('a', 'quit', 1000)])).toEqual([
      { size: 3, marks: [mark('a', 1, true, null, 9000)] },
    ]);
  });

  it.each([
    [5, 'stuck', stuckPath(5, 0)],
    [6, 'stuck', stuckPath(6, 0)],
    [5, 'won', knightTour(5, 0)!],
  ])('counts the squares of a %i×%s tour as the replayed board does', (size, status, path) => {
    const seed = knightSeed(size);
    const codes = codesOf(path, size);
    const [of] = groupMarks(KNIGHT_TOUR_ID, [row('a', seed, status, codes, 1234)]);
    expect(of!.marks[0]!.score).toBe(trialScore(replayTrial(KNIGHT_TOUR_ID, seed, codes)!));
  });
});

describe('marksFor', () => {
  const table = [mark('a', 1, true, null, 1), mark('b', 1, true, null, 1), mark('c', 3, true, null, 2), mark('me', 4, true, null, 3)];
  const all: SizeMarks[] = [
    { size: 5, marks: table },
    { size: 6, marks: table },
  ];
  const shown = (size: number, me: string) => marksFor(all, size, me).map((of) => [of.size, of.marks.map((m) => m.playerId)]);

  it('gives the whole table of the size at hand and, of the others, the leaders and the own mark', () => {
    expect(shown(5, 'me')).toEqual([
      [5, ['a', 'b', 'c', 'me']],
      [6, ['a', 'b', 'me']],
    ]);
    expect(shown(6, 'a')).toEqual([
      [5, ['a', 'b']],
      [6, ['a', 'b', 'c', 'me']],
    ]);
    expect(shown(8, 'nobody')).toEqual([
      [5, ['a', 'b']],
      [6, ['a', 'b']],
    ]);
  });
});

describe('the texts of the best marks', () => {
  const lookup: Lookup = (id) => ({ id, name: id === 'me' ? 'Ann' : id, color: '#000', online: true, mine: id === 'me' });

  it('shows the time of a finished board and the squares of an unfinished one', () => {
    expect(markText(mark('a', 1, true, 25, 65_300))).toBe('01:05,3');
    expect(markText(mark('a', 1, false, 12, 9000))).toBe('12 casillas · 00:09,0');
    expect(markText(mark('a', 1, false, 1, 500))).toBe('1 casilla · 00:00,5');
  });

  it('names who leads: you, somebody else, a tie or nobody', () => {
    const mine = mark('me', 1, true, null, 2000);
    const bob = mark('Bob', 1, true, null, 2000);
    expect(leadersText([mine, mark('Bob', 2, true, null, 3000)], lookup)).toBe('Vas primero, con 00:02,0');
    expect(leadersText([bob, mark('me', 2, true, null, 3000)], lookup)).toBe('Va primero Bob, con 00:02,0');
    expect(leadersText([mine, bob], lookup)).toBe('Comparten el 1.º: tú y Bob, con 00:02,0');
    expect(leadersText([], lookup)).toBe('');
  });
});

describe('the best marks of a room', () => {
  let rig: Rig;

  beforeAll(async () => {
    rig = await new Rig().start();
  });

  afterAll(async () => {
    await rig?.stop();
  });

  async function fakeAnswers(verdict: 'ok' | 'reject'): Promise<void> {
    await fetch(`${rig.fake.origin}/_config`, { method: 'POST', body: JSON.stringify({ body: { verdict, reasons: [] } }) });
  }

  const attemptOf = (s: PublicState, c: Client) => s.trial!.attempts.find((x) => x.playerId === c.playerId)!;
  const won = (c: Client, place: number, timeMs: number) => mark(c.playerId, place, true, null, timeMs);

  // Solves the board after thinking for `delay`, so that attempts are apart in time.
  async function solve(c: Client, delay: number): Promise<PublicState> {
    const board = squareBoard(await startAttempt(c));
    const moves = squareSolution(board.cells, board.fixed).flatMap((value, cell) => (board.fixed.includes(cell) ? [] : [{ cell, value }]));
    const done = c.next((m) => m.t === 'state' && m.state.trial?.attempts.find((x) => x.playerId === c.playerId)?.status === 'won', 30_000);
    await wait(delay);
    await play(c, moves);
    const message = await done;
    if (message.t !== 'state') throw new Error('unreachable');
    return message.state;
  }

  const newRound = (host: Client, players: Client[], after: number) =>
    act(host, { t: 'pick', game: 'magic-square' }, players, (s) => s.game === 'magic-square' && s.trial!.round > after);

  async function recordsSeen(players: Client[]): Promise<SizeMarks[]> {
    await Promise.all(players.map((c) => c.sync()));
    const [first, ...rest] = players.map((c) => lastState(c).trial!.records);
    for (const other of rest) expect(other).toEqual(first);
    return first!;
  }

  it('keeps the best of every round, drops rejected ones and survives a restart', async () => {
    const { code, players } = await room(rig.room.origin, rig.open, 2);
    const [a, b] = players as [Client, Client];

    const first = await newRound(a, players, 0);
    expect(first.trial!.records).toEqual([]);
    const aFirst = attemptOf(await solve(a, 1200), a).timeMs!;
    const bFirst = attemptOf(await solve(b, 3000), b).timeMs!;
    expect(aFirst).toBeLessThan(bFirst);
    expect(await recordsSeen(players)).toEqual([{ size: 3, marks: [won(a, 1, aFirst), won(b, 2, bFirst)] }]);

    await newRound(a, players, first.trial!.round);
    const aWorse = attemptOf(await solve(a, 3000), a).timeMs!;
    expect(aWorse).toBeGreaterThan(aFirst);
    expect(await recordsSeen(players)).toEqual([{ size: 3, marks: [won(a, 1, aFirst), won(b, 2, bFirst)] }]);
    const bBetter = attemptOf(await solve(b, 0), b).timeMs!;
    expect(bBetter).toBeLessThan(aFirst);
    const standing = [{ size: 3, marks: [won(b, 1, bBetter), won(a, 2, aFirst)] }];
    expect(await recordsSeen(players)).toEqual(standing);

    const second = lastState(a).trial!.round;
    await reviewsStored(rig.room.origin, code, 4);
    await newRound(a, players, second);
    await fakeAnswers('reject');
    try {
      const voided = Promise.all(players.map((c) => c.next((m) => m.t === 'state' && m.state.trial!.attempts.some((x) => x.voided), 30_000)));
      const ended = await solve(a, 0);
      const rejectedTime = attemptOf(ended, a).timeMs!;
      expect(rejectedTime).toBeLessThan(aFirst);
      expect(ended.trial!.records[0]!.marks).toContainEqual(expect.objectContaining({ playerId: a.playerId, timeMs: rejectedTime }));
      for (const message of await voided) expect(message).toMatchObject({ state: { trial: { records: standing } } });
    } finally {
      await fakeAnswers('ok');
    }

    await Promise.all(rig.open.map((c) => c.close()));
    await rig.restartRoom();
    const back = [await rig.join(code, 'P0', a.token), await rig.join(code, 'P1', b.token)];
    expect(await recordsSeen(back)).toEqual(standing);
  }, 90_000);

  it('sends none to a player on their own', async () => {
    const code = await rig.create('solo');
    const a = await rig.join(code, 'Ann');
    await act(a, { t: 'pick', game: 'magic-square' }, [a], (s) => s.game === 'magic-square');
    const end = await solve(a, 0);
    expect(end.trial!.records).toEqual([]);
    await reviewsStored(rig.room.origin, code, 1);
    await a.sync();
    expect(lastState(a).trial!.records).toEqual([]);
  }, 30_000);
});
