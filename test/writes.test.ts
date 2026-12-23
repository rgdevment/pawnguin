import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { squareName } from '../src/shared/games/knight-tour';
import type { GameId, PublicState } from '../src/shared/protocol';
import type { DuelGameId } from '../src/shared/games/duels';
import { knockoutOver, thirdPlaceMatch } from '../src/shared/competition/knockout';
import { act, bracket, cup, resignGame, room, seatsOf, type Cup } from './competition-games';
import { duelState, duelTable, openChessGame, playDuel, rejected, reviewsStored, shortCheckersWin, type Table } from './duel-games';
import { Client, createRoom, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';
import { knightTour, squareSolution } from './solvers';

// Rows written for one finished attempt: its start, the flushes of its moves, its end and its stored verdict.
const ATTEMPT_ROW_BUDGET = 6;
const PACE_MS = 215;
// A game for two: its insert at the first move, one flush per 32 moves, its end and the two stored verdicts.
const duelRowBudget = (plies: number) => 4 + Math.floor(plies / 32);

let tw: TestWorker;
let persist: string;
const open: Client[] = [];

beforeAll(async () => {
  persist = makePersistDir();
  tw = await startTestWorker(persist);
});

afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => {})));
  await tw?.stop();
  removeDir(persist);
});

async function rowsWritten(code: string): Promise<number> {
  const res = await fetch(`${tw.origin}/api/rooms/${code}/writes`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { rowsWritten: number }).rowsWritten;
}

async function reviewed(code: string): Promise<void> {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    const res = await fetch(`${tw.origin}/api/rooms/${code}/reviews`);
    if (((await res.json()) as unknown[]).length > 0) return;
    await wait(50);
  }
  throw new Error('the attempt was never reviewed');
}

async function soloPlayer(game: GameId, accept: (s: PublicState) => boolean = () => true): Promise<{ code: string; c: Client }> {
  const code = await createRoom(tw.origin);
  const c = await Client.join(tw.origin, code, 'Ann');
  open.push(c);
  for (let i = 0; i < 60; i++) {
    const next = c.nextState((s) => s.game === game && s.trial !== null);
    c.send({ t: 'pick', game });
    if (accept(await next)) return { code, c };
  }
  throw new Error('never drew the wanted board');
}

describe('storage writes per attempt', () => {
  it(`a full 8×8 knight's tour writes at most ${ATTEMPT_ROW_BUDGET} rows`, async () => {
    const { code, c } = await soloPlayer('knight-tour', (s) => s.trial?.size === 8);
    const before = await rowsWritten(code);
    c.send({ t: 'start' });
    const started = await c.nextState((s) => s.trial?.mine?.game === 'knight-tour');
    const mine = started.trial!.mine!;
    const tour = knightTour(mine.size, mine.game === 'knight-tour' ? (mine.path[0] as number) : 0)!;
    const won = c.next((m) => m.t === 'state' && m.state.trial?.attempts[0]?.status === 'won', 30_000);
    for (const square of tour.slice(1)) {
      c.send({ t: 'move', move: { to: squareName(square, mine.size) } });
      await wait(PACE_MS);
    }
    await won;
    await reviewed(code);
    const used = (await rowsWritten(code)) - before;
    console.info(`rows written for an 8×8 knight's tour (63 moves): ${used}`);
    expect(used).toBeLessThanOrEqual(ATTEMPT_ROW_BUDGET);
  }, 60_000);

  it(`a magic square with 10 rejected and 10 accepted moves writes at most ${ATTEMPT_ROW_BUDGET} rows`, async () => {
    const { code, c } = await soloPlayer('magic-square');
    const before = await rowsWritten(code);
    c.send({ t: 'start' });
    const started = await c.nextState((s) => s.trial?.mine?.game === 'magic-square');
    const mine = started.trial!.mine!;
    if (mine.game !== 'magic-square') throw new Error('unreachable');
    const fixed = mine.fixed[0] as number;
    const solution = squareSolution(mine.cells, mine.fixed);
    const won = c.next((m) => m.t === 'state' && m.state.trial?.attempts[0]?.status === 'won', 30_000);
    for (let i = 0; i < 10; i++) {
      c.send({ t: 'move', move: { cell: fixed, value: 1 } });
      await wait(PACE_MS);
    }
    const free = solution.map((_, i) => i).filter((i) => i !== fixed);
    const first = free[0] as number;
    c.send({ t: 'move', move: { cell: first, value: solution[first] === 1 ? 2 : 1 } });
    await wait(PACE_MS);
    c.send({ t: 'move', move: { cell: first, value: null } });
    await wait(PACE_MS);
    for (const cell of free) {
      c.send({ t: 'move', move: { cell, value: solution[cell] } });
      await wait(PACE_MS);
    }
    await won;
    await reviewed(code);
    const used = (await rowsWritten(code)) - before;
    console.info(`rows written for a magic square (10 rejected, 10 accepted moves): ${used}`);
    expect(used).toBeLessThanOrEqual(ATTEMPT_ROW_BUDGET);
  }, 60_000);

  it('adds no rows for a new or an improved best mark of the room', async () => {
    const code = await createRoom(tw.origin);
    const c = await Client.join(tw.origin, code, 'Ann');
    open.push(c);
    const measure = async (delay: number, round: number) => {
      const next = c.nextState((s) => s.game === 'magic-square' && s.trial!.attempts.length === 0);
      c.send({ t: 'pick', game: 'magic-square' });
      await next;
      const before = await rowsWritten(code);
      const started = c.nextState((s) => s.trial?.mine?.game === 'magic-square');
      c.send({ t: 'start' });
      const mine = (await started).trial!.mine!;
      if (mine.game !== 'magic-square') throw new Error('unreachable');
      const solution = squareSolution(mine.cells, mine.fixed);
      const won = c.next((m) => m.t === 'state' && m.state.trial?.attempts[0]?.status === 'won', 30_000);
      await wait(delay);
      for (const [cell, value] of solution.entries()) {
        if (mine.fixed.includes(cell)) continue;
        c.send({ t: 'move', move: { cell, value } });
        await wait(PACE_MS);
      }
      const message = await won;
      if (message.t !== 'state') throw new Error('unreachable');
      await reviewsStored(tw.origin, code, round);
      return {
        used: (await rowsWritten(code)) - before,
        time: message.state.trial!.attempts[0]!.timeMs!,
        best: message.state.trial!.records[0]!.marks[0]!.timeMs,
      };
    };

    const fresh = await measure(1500, 1);
    const worse = await measure(3000, 2);
    const better = await measure(0, 3);
    expect(fresh.best).toBe(fresh.time);
    expect(worse.best).toBe(fresh.time);
    expect(better.best).toBe(better.time);
    expect(better.time).toBeLessThan(fresh.time);
    console.info(`rows written for an attempt with a new best mark: ${fresh.used}, with none: ${worse.used}, with an improved one: ${better.used}`);
    expect([fresh.used, better.used]).toEqual([worse.used, worse.used]);
    expect(worse.used).toBeLessThanOrEqual(ATTEMPT_ROW_BUDGET);
  }, 60_000);
});

// Plays the game with illegal moves from both players and a draw offer along the way.
async function noisyDuel(game: DuelGameId, codes: string[], finish: (table: Table) => Promise<void>): Promise<number> {
  const table = await duelTable(tw.origin, game, open);
  const before = await rowsWritten(table.code);
  const half = codes.length >> 1;
  await playDuel(table, codes.slice(0, half));
  const [mover, other] = half % 2 === 0 ? table.players : [table.players[1], table.players[0]];
  for (let i = 0; i < 3; i++) await rejected(mover, { t: 'move', move: 'zz' }, 'bad-move');
  await rejected(other, { t: 'move', move: codes[half] }, 'not-your-turn');
  await duelState(other, { t: 'draw' }, (d) => d.drawOffer !== null);
  await playDuel(table, codes.slice(half), half);
  await finish(table);
  await reviewsStored(tw.origin, table.code, 2);
  return (await rowsWritten(table.code)) - before;
}

describe('storage writes per game for two', () => {
  it('an 80-ply chess game stays within its row budget', async () => {
    const codes = openChessGame(80);
    const used = await noisyDuel('chess', codes, async ({ players: [a] }) => {
      await duelState(a, { t: 'quit' }, (d) => d.outcome?.reason === 'resign');
    });
    console.info(`rows written for a chess game (${codes.length} plies, 4 rejected moves, 1 draw offer): ${used}`);
    expect(used).toBeLessThanOrEqual(duelRowBudget(codes.length));
  }, 60_000);

  it('a checkers game played to its end stays within its row budget', async () => {
    const codes = shortCheckersWin();
    const used = await noisyDuel('checkers', codes, async () => {});
    console.info(`rows written for a checkers game (${codes.length} plies, 4 rejected moves, 1 draw offer): ${used}`);
    expect(used).toBeLessThanOrEqual(duelRowBudget(codes.length));
  }, 60_000);
});

describe('storage writes of the room itself', () => {
  it('writes one row per real change of game, seats or name, and none when nothing changes', async () => {
    const code = await createRoom(tw.origin);
    const a = await Client.join(tw.origin, code, 'Ann');
    const b = await Client.join(tw.origin, code, 'Bob');
    open.push(a, b);
    const used: Record<string, number> = {};
    const measure = async (what: string, c: Client, ...messages: unknown[]) => {
      const before = await rowsWritten(code);
      for (const message of messages) {
        c.send(message);
        await wait(PACE_MS);
      }
      await c.sync();
      used[what] = (await rowsWritten(code)) - before;
    };
    const chess = { t: 'pick', game: 'chess' };

    await measure('pick another game', a, chess);
    await measure('pick the same idle game 3 times', a, chess, chess, chess);
    await measure('sit', a, { t: 'sit' });
    await measure('sit again', a, { t: 'sit' });
    await measure('reset an idle round 3 times', a, { t: 'reset' }, { t: 'reset' }, { t: 'reset' });
    await measure('stand', a, { t: 'stand' });
    await measure('same name', a, { t: 'hello', name: 'Ann' });
    await measure('rename', a, { t: 'hello', name: 'Anna' });
    await measure('pick three in a row', a, { t: 'pick', game: 'three-in-a-row' });
    await measure('first seat of three', a, { t: 'sit' });
    await measure('second seat of three', b, { t: 'sit' });
    await measure('first move of three', a, { t: 'move', move: { cell: 0 } });
    console.info(`rows written by the room: ${JSON.stringify(used)}`);
    expect(used).toEqual({
      'pick another game': 1,
      'pick the same idle game 3 times': 0,
      sit: 1,
      'sit again': 0,
      'reset an idle round 3 times': 0,
      stand: 1,
      'same name': 0,
      rename: 1,
      'pick three in a row': 1,
      'first seat of three': 1,
      'second seat of three': 2,
      'first move of three': 1,
    });
  });

  it('still opens a new round once the last one was played', async () => {
    const { code, players } = await duelTable(tw.origin, 'chess', open);
    const [a] = players;
    await playDuel({ code, players }, ['e2e4']);
    const ended = await duelState(a, { t: 'quit' }, (d) => d.outcome !== null);
    await reviewsStored(tw.origin, code, 2);
    const before = await rowsWritten(code);
    const again = await duelState(a, { t: 'pick', game: 'chess' }, (d) => d.outcome === null);
    expect(again).toMatchObject({ round: ended.round + 1, plies: 0 });
    expect((await rowsWritten(code)) - before).toBe(1);
  });
});

// Rows of a game for two ended after one move: its insert, its end and the two stored verdicts.
const LOOSE_GAME_ROWS = 4;
const KNOCKOUT_GAME_ROWS = LOOSE_GAME_ROWS + 1;

async function spent(code: string, work: () => Promise<unknown>): Promise<number> {
  const before = await rowsWritten(code);
  await work();
  return (await rowsWritten(code)) - before;
}

// Both entrants start and give up, one after the other.
async function twoAttempts({ code, players }: Cup): Promise<void> {
  for (const c of players) {
    await act(c, { t: 'start' }, players, (s) => s.trial!.attempts.some((x) => x.playerId === c.playerId));
    await act(c, { t: 'quit' }, players, (s) => s.trial!.attempts.some((x) => x.playerId === c.playerId && x.status === 'quit'));
  }
  await reviewsStored(tw.origin, code, 2);
}

describe('storage writes per competition', () => {
  it('opens a race or a knockout for the row that picking a game costs', async () => {
    const { code, players } = await room(tw.origin, open, 2);
    const [a] = players as [Client, Client];
    const picked = await spent(code, () => act(a, { t: 'pick', game: 'magic-square' }, players, (s) => s.game === 'magic-square'));
    const race = await spent(code, () => act(a, { t: 'compete', game: 'magic-square' }, players, (s) => s.competition?.format === 'race'));
    const knockout = await spent(code, () => act(a, { t: 'compete', game: 'chess' }, players, (s) => s.competition?.format === 'knockout'));
    console.info(`rows written to pick a game: ${picked}, open a race: ${race}, open a knockout: ${knockout}`);
    expect([picked, race, knockout]).toEqual([1, 1, 1]);
  });

  it('adds one row to the attempts of a whole race for two', async () => {
    const measure = async (t: 'pick' | 'compete'): Promise<number> => {
      const made = await room(tw.origin, open, 2);
      return spent(made.code, async () => {
        await act(made.players[0]!, { t, game: 'magic-square' }, made.players, (s) => s.game === 'magic-square');
        await twoAttempts(made);
      });
    };
    const loose = await measure('pick');
    const raced = await measure('compete');
    console.info(`rows written for two attempts after a pick: ${loose}, as a race: ${raced}`);
    expect([loose, raced]).toEqual([7, 8]);
  });

  it('writes one row when an entrant leaves a race before starting and one when they come back', async () => {
    const { code, players } = await cup(tw.origin, open, 2, 'magic-square');
    const [a, b] = players as [Client, Client];
    const left = await spent(code, async () => {
      const gone = a.nextState((s) => s.players.some((p) => p.id === b.playerId && !p.online));
      await b.close();
      await gone;
    });
    const back = await spent(code, async () => {
      open.push(await Client.join(tw.origin, code, 'P1', b.token));
    });
    console.info(`rows written to leave a race before starting: ${left}, to come back: ${back}`);
    expect([left, back]).toEqual([1, 1]);
  });

  it('writes one row more per knockout game than for a loose one', async () => {
    const table = await duelTable(tw.origin, 'chess', open);
    const loose = await spent(table.code, async () => {
      await playDuel(table, ['e2e4']);
      await duelState(table.players[0], { t: 'quit' }, (d) => d.outcome !== null);
      await reviewsStored(tw.origin, table.code, 2);
    });
    const { code, players } = await cup(tw.origin, open, 2);
    const inCup = await spent(code, async () => {
      await resignGame(players, 0, players[0]!);
      await reviewsStored(tw.origin, code, 2);
    });
    console.info(`rows written for a one-move game: loose ${loose}, in a knockout ${inCup}`);
    expect([loose, inCup]).toEqual([LOOSE_GAME_ROWS, KNOCKOUT_GAME_ROWS]);
  });

  it('writes a whole knockout of four as its opening and four games', async () => {
    const { code, players } = await room(tw.origin, open, 4);
    const used = await spent(code, async () => {
      const opened = await act(players[0]!, { t: 'compete', game: 'chess' }, players, (s) => s.competition !== null);
      for (const match of [0, 1, 2, thirdPlaceMatch(bracket(opened))!]) await resignGame(players, match, seatsOf(players, match)[0]);
      expect(knockoutOver(bracket(await act(players[0]!, { t: 'watch', match: 2 }, [players[0]!], () => true)))).toBe(true);
      await reviewsStored(tw.origin, code, 8);
    });
    console.info(`rows written for a knockout of four (4 games): ${used}`);
    expect(used).toBe(1 + 4 * KNOCKOUT_GAME_ROWS);
  });
});
