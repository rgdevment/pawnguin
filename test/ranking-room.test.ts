import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AnticheatRequest } from '../src/anticheat/contract';
import { magicSquares } from '../src/server/games/seeds';
import { sizedBoard, type BoardKey } from '../src/shared/boards';
import { knightTargets, squareName } from '../src/shared/games/knight-tour';
import type { TrialGameId } from '../src/shared/games/trials';
import type { PublicAttempt, PublicState } from '../src/shared/protocol';
import { Client, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';
import { HUMAN_SIGNALS, apiFor, startRankingWorker, uniqueId, type Api } from './ranking-helpers';
import { lastState, pick, play, quit, squareBoard } from './rig';

const SETTLE_MS = 500;
const KNIGHT: BoardKey = 'knight-tour-5';

let fake: TestWorker;
let tw: TestWorker;
let api: Api;
const dirs: string[] = [];
const open: Client[] = [];

beforeAll(async () => {
  dirs.push(makePersistDir(), makePersistDir(), makePersistDir());
  fake = await startTestWorker(dirs[0]!, 'test/fixtures/anticheat/wrangler.jsonc', dirs[2]);
  tw = await startRankingWorker(dirs[1]!, { registry: dirs[2]!, debugReviews: true });
  api = apiFor(tw.origin);
});

afterAll(async () => {
  await tw?.stop();
  await fake?.stop();
  dirs.forEach(removeDir);
});

beforeEach(async () => {
  await fetch(`${fake.origin}/_reset`);
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close().catch(() => {})));
});

const setFake = (config: { status?: number; body: unknown }) => fetch(`${fake.origin}/_config`, { method: 'POST', body: JSON.stringify(config) });
const account = () => api.newAccount(uniqueId('g'));

async function enter(mode: 'solo' | 'room' = 'solo'): Promise<{ code: string; c: Client }> {
  const res = await api.post('/api/rooms', { mode });
  const { code } = (await res.json()) as { code: string };
  const c = await Client.join(tw.origin, code, 'Ann');
  open.push(c);
  return { code, c };
}

async function start(c: Client, game: TrialGameId, size: number, ticket?: string): Promise<PublicState> {
  const started = c.nextState((s) => s.trial?.mine != null);
  c.send({ t: 'start', game, size, ...(ticket ? { ticket } : {}) });
  return started;
}

const attemptOf = (c: Client): PublicAttempt => lastState(c).trial!.attempts.find((a) => a.playerId === c.playerId)!;

async function jumpThenQuit(c: Client, jumps: number): Promise<PublicAttempt> {
  const mine = lastState(c).trial!.mine!;
  if (mine.game !== 'knight-tour') throw new Error('not a knight board');
  const path = [...mine.path];
  for (let i = 0; i < jumps; i++) path.push(knightTargets(path.at(-1)!, mine.size, new Set(path))[0]!);
  await play(c, path.slice(1).map((to) => ({ to: squareName(to, mine.size) })));
  await quit(c);
  const attempt = attemptOf(c);
  expect(attempt.done).toBe(jumps + 1);
  return attempt;
}

async function knightRun(ticket: string | undefined, jumps = 3) {
  const room = await enter();
  await start(room.c, 'knight-tour', 5, ticket);
  return { ...room, attempt: await jumpThenQuit(room.c, jumps) };
}

async function until<T>(read: () => Promise<T>, ok: (value: T) => boolean, timeoutMs = 8000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() > end) throw new Error(`timed out on ${JSON.stringify(value)}`);
    await wait(50);
  }
}

type Review = { verdict: string; source: string };

// The review is stored just before the hook runs, so give the hook time before asserting that nothing changed.
async function reviewed(code: string): Promise<Review> {
  const read = async () => (await (await api.get(`/api/rooms/${code}/reviews`)).json()) as Review[];
  const [review] = await until(read, (rows) => rows.length === 1);
  await wait(SETTLE_MS);
  return review!;
}

const listed = async (board: string, handle: string) => (await api.ranking(board)).find((e) => e.handle === handle);
const queued = async (board: string, handle: string) =>
  (await api.reviews()).boards.some((b) => b.board === board && b.items.some((i) => i.handle === handle));

async function expectNothing(board: string, player: { handle: string; cookie: string }): Promise<void> {
  expect(await api.mine(board, player.cookie)).toMatchObject({ personal: null, public: null, inReview: false, pendingAt: null });
  expect(await listed(board, player.handle)).toBeUndefined();
  expect(await queued(board, player.handle)).toBe(false);
}

describe('a solo attempt in a real room reaches the ranking', () => {
  it('ok verdict: the public entry carries the time and score of the room', async () => {
    const p = await account();
    const { attempt } = await knightRun(await api.ticket(p.cookie, 'knight-tour'));
    const entry = await until(() => listed(KNIGHT, p.handle), (e) => e !== undefined);
    const sent = ((await (await fetch(`${fake.origin}/_requests`)).json()) as { body: AnticheatRequest }[])[0]!.body;
    expect(sent.result).toEqual({ won: false, score: attempt.done, timeMs: attempt.timeMs });
    expect(entry).toMatchObject({ won: false, score: attempt.done, timeMs: attempt.timeMs });
    const mine = await api.mine(KNIGHT, p.cookie);
    expect(mine.public).toMatchObject({ state: 'ok', attemptId: sent.attemptId, timeMs: attempt.timeMs });
    expect(mine.personal).toMatchObject({ score: attempt.done, timeMs: attempt.timeMs });
  });

  it('records nothing without a ticket', async () => {
    const p = await account();
    const { code } = await knightRun(undefined);
    expect(await reviewed(code)).toMatchObject({ verdict: 'ok', source: 'service' });
    await expectNothing(KNIGHT, p);
  });

  it('records nothing for a knight tour given up before the first move', async () => {
    const p = await account();
    const { code } = await knightRun(await api.ticket(p.cookie, 'knight-tour'), 0);
    expect(await reviewed(code)).toMatchObject({ verdict: 'ok', source: 'service' });
    await expectNothing(KNIGHT, p);
  });

  it('records nothing for an abandoned magic square', async () => {
    const p = await account();
    const { code, c } = await enter();
    await start(c, 'magic-square', 3, await api.ticket(p.cookie, 'magic-square'));
    await quit(c);
    await reviewed(code);
    await expectNothing('magic-square-3', p);
  });

  it.each([
    ['suspect verdict', { body: { verdict: 'suspect', reasons: ['x'] } }, 'service'],
    ['anticheat answering 500', { status: 500, body: 'boom' }, 'fallback'],
  ])('%s: goes to review, not public', async (_name, config, source) => {
    await setFake(config);
    const p = await account();
    const { code, attempt } = await knightRun(await api.ticket(p.cookie, 'knight-tour'));
    const mine = await until(() => api.mine(KNIGHT, p.cookie) as Promise<{ pendingAt?: number | null; public: unknown; personal: unknown; inReview: boolean }>, (m) => m.pendingAt != null);
    expect(await reviewed(code)).toMatchObject({ source });
    expect(mine).toMatchObject({ public: null, inReview: true, personal: { score: attempt.done, timeMs: attempt.timeMs } });
    expect(mine).toMatchObject({ pendingAttemptId: expect.stringMatching(new RegExp(`\\.\\d+\\.${attempt.playerId}$`)) });
    expect(await listed(KNIGHT, p.handle)).toBeUndefined();
    expect(await queued(KNIGHT, p.handle)).toBe(true);
  });

  it('reject verdict records nothing', async () => {
    await setFake({ body: { verdict: 'reject', reasons: ['x'] } });
    const p = await account();
    const { code } = await knightRun(await api.ticket(p.cookie, 'knight-tour'));
    expect(await reviewed(code)).toMatchObject({ verdict: 'reject', source: 'service' });
    await expectNothing(KNIGHT, p);
  });

  it.each([
    ['webdriver', { ...HUMAN_SIGNALS, webdriver: true }],
    ['an untrusted click', { ...HUMAN_SIGNALS, trustedClick: false }],
  ])('a ticket issued with %s records nothing, personal included', async (_name, signals) => {
    const p = await account();
    const { code } = await knightRun(await api.ticket(p.cookie, 'knight-tour', signals));
    expect(await reviewed(code)).toMatchObject({ verdict: 'ok', source: 'service' });
    await expectNothing(KNIGHT, p);
  });

  it('a ticket ranks only one attempt, also across rooms', async () => {
    const p = await account();
    const ticket = await api.ticket(p.cookie, 'knight-tour');
    const first = await knightRun(ticket, 2);
    await until(() => listed(KNIGHT, p.handle), (e) => e !== undefined);
    const second = await knightRun(ticket, 5);
    const mine = await until(() => api.mine(KNIGHT, p.cookie), (m) => m.personal?.['score'] === second.attempt.done);
    expect(mine.public).toMatchObject({ score: first.attempt.done, timeMs: first.attempt.timeMs });
    expect(mine).toMatchObject({ pendingAt: null, inReview: false });
    expect(await listed(KNIGHT, p.handle)).toMatchObject({ score: first.attempt.done });
  });

  it('a ticket for the other game records nothing', async () => {
    const p = await account();
    const { code } = await knightRun(await api.ticket(p.cookie, 'magic-square'));
    await reviewed(code);
    await expectNothing(KNIGHT, p);
    await expectNothing('magic-square-3', p);
  });

  it('an attempt in a normal room updates the personal record only', async () => {
    const p = await account();
    const ticket = await api.ticket(p.cookie, 'knight-tour');
    const { c } = await enter('room');
    // Rooms draw the size at random and 7x7 has no board, so draw again until it is a ranked one.
    while (!sizedBoard('knight-tour', (await pick(c, 'knight-tour')).trial!.size));
    const state = await start(c, 'knight-tour', 5, ticket);
    const board = `knight-tour-${state.trial!.size}`;
    const attempt = await jumpThenQuit(c, 3);
    const mine = await until(() => api.mine(board, p.cookie), (m) => m.personal !== null);
    expect(mine).toMatchObject({ personal: { score: attempt.done, timeMs: attempt.timeMs }, public: null, inReview: false, pendingAt: null });
    expect(await listed(board, p.handle)).toBeUndefined();
    expect(await queued(board, p.handle)).toBe(false);
  });

  it.each([3, 4])('a solved magic square of order %i enters its own board', async (size) => {
    const p = await account();
    const { c } = await enter();
    const state = await start(c, 'magic-square', size, await api.ticket(p.cookie, 'magic-square'));
    const { cells, fixed } = squareBoard(state);
    const solution = magicSquares(size).find((s) => fixed.every((i) => s[i] === cells[i]))!;
    const won = c.nextState((s) => s.trial?.attempts[0]?.status === 'won');
    await play(c, solution.map((value, cell) => ({ cell, value })).filter((m) => !fixed.includes(m.cell)));
    await won;
    const board = `magic-square-${size}`;
    const entry = await until(() => listed(board, p.handle), (e) => e !== undefined);
    expect(entry).toMatchObject({ won: true, score: null, timeMs: attemptOf(c).timeMs });
    expect((await api.mine(`magic-square-${7 - size}`, p.cookie)).personal).toBeNull();
  });
});

describe('the same attemptId delivered again', () => {
  const snapshot = async (handle: string, cookie: string) => ({ mine: await api.mine(KNIGHT, cookie), entry: await listed(KNIGHT, handle) });

  it.each(['service', 'fallback'] as const)('leaves ranking, personal and timestamps as they were (source %s)', async (source) => {
    const p = await account();
    const attempt = { ticket: await api.ticket(p.cookie, 'knight-tour'), attemptId: uniqueId('i'), seed: '5:a1', source };
    await api.finish(attempt);
    const before = await snapshot(p.handle, p.cookie);
    await wait(20);
    expect((await api.finish(attempt)).rows).toBe(0);
    expect(await snapshot(p.handle, p.cookie)).toEqual(before);
  });

  it('ok after a fallback ends public and no longer pending', async () => {
    const p = await account();
    const attempt = { ticket: await api.ticket(p.cookie, 'knight-tour'), attemptId: uniqueId('j'), seed: '5:a1', result: { won: true, timeMs: 7000 } };
    await api.finish({ ...attempt, source: 'fallback' });
    expect(await queued(KNIGHT, p.handle)).toBe(true);
    await api.finish({ ...attempt, source: 'service' });
    expect(await api.mine(KNIGHT, p.cookie)).toMatchObject({ public: { state: 'ok', timeMs: 7000 }, pendingAt: null, inReview: false });
    expect(await listed(KNIGHT, p.handle)).toMatchObject({ timeMs: 7000 });
    expect(await queued(KNIGHT, p.handle)).toBe(false);
  });
});
