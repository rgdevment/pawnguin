import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnticheatRequest } from '../src/anticheat/contract';
import { formatKnightSeed, knightTargets, squareName } from '../src/shared/games/knight-tour';
import { formatSquareSeed } from '../src/shared/games/magic-square';
import type { GameId, PublicState, RejectReason } from '../src/shared/protocol';
import { assertContractRequest } from './contract';
import { Client, createRoom, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';
import { knightTour, squareSolution, stuckPath } from './solvers';

interface Recorded {
  method: string;
  contentType: string | null;
  body: AnticheatRequest;
}

interface Review {
  attempt_id: string;
  player_id: string;
  round: number;
  verdict: string;
  reasons: string | string[];
  source: string;
  at: number;
}

const PACE_MS = 215;

let fake: TestWorker;
let room: TestWorker;
let orphan: TestWorker;
let plain: TestWorker;
const dirs: string[] = [];
const open: Client[] = [];

beforeAll(async () => {
  for (let i = 0; i < 5; i++) dirs.push(makePersistDir());
  fake = await startTestWorker(dirs[0]!, 'test/fixtures/anticheat/wrangler.jsonc', dirs[2]);
  room = await startTestWorker(dirs[1]!, 'wrangler.jsonc', dirs[2]);
  // Private registries: these two cannot resolve the fake, and one of them hides the reviews endpoint.
  orphan = await startTestWorker(dirs[3]!);
  plain = await startTestWorker(dirs[4]!, 'wrangler.jsonc', undefined, { debugReviews: false });
});

afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => {})));
  await Promise.all([room?.stop(), orphan?.stop(), plain?.stop()]);
  await fake?.stop();
  dirs.forEach(removeDir);
});

const control = (path: string, body?: unknown) =>
  fetch(`${fake.origin}${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
const recorded = async () => (await (await control('/_requests')).json()) as Recorded[];

async function requestsFor(code: string, n: number, timeoutMs = 8000): Promise<AnticheatRequest[]> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const mine = (await recorded()).filter((r) => r.body.roomId.startsWith(`${code}-`));
    if (mine.length >= n) {
      await wait(250);
      const settled = (await recorded()).filter((r) => r.body.roomId.startsWith(`${code}-`));
      expect(settled, 'no extra requests').toHaveLength(n);
      for (const r of settled) {
        expect(r.method).toBe('POST');
        expect(r.contentType).toBe('application/json');
      }
      return settled.map((r) => r.body);
    }
    if (Date.now() > end) throw new Error(`only ${mine.length} of ${n} requests arrived`);
    await wait(50);
  }
}

async function reviewsOf(origin: string, code: string): Promise<Review[]> {
  const res = await fetch(`${origin}/api/rooms/${code}/reviews`);
  expect(res.status).toBe(200);
  return (await res.json()) as Review[];
}

async function waitReviews(origin: string, code: string, n: number, timeoutMs = 8000): Promise<Review[]> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await reviewsOf(origin, code);
    if (got.length >= n) return got;
    if (Date.now() > end) throw new Error(`only ${got.length} of ${n} reviews stored`);
    await wait(50);
  }
}

const reasonsOf = (r: Review): string[] => (typeof r.reasons === 'string' ? (JSON.parse(r.reasons) as string[]) : r.reasons);

async function join(origin: string, code: string, name: string): Promise<Client> {
  const c = await Client.join(origin, code, name);
  open.push(c);
  return c;
}

async function setup(origin = room.origin) {
  const code = await createRoom(origin);
  const a = await join(origin, code, 'Ann');
  const b = await join(origin, code, 'Bob');
  return { code, a, b };
}

function lastState(c: Client): PublicState {
  for (let i = c.messages.length - 1; i >= 0; i--) {
    const m = c.messages[i]!;
    if (m.t === 'state' || m.t === 'welcome') return m.state;
  }
  throw new Error('no state yet');
}

async function fresh(code: string): Promise<PublicState> {
  return lastState(await join(room.origin, code, 'Watcher'));
}

async function pick(host: Client, game: GameId): Promise<PublicState> {
  const p = host.nextState((s) => s.game === game);
  host.send({ t: 'pick', game });
  return p;
}

async function startAttempt(c: Client): Promise<PublicState> {
  const p = c.nextState((s) => s.trial?.mine != null);
  c.send({ t: 'start' });
  return p;
}

async function expectReject(c: Client, msg: unknown, reason: RejectReason): Promise<void> {
  const p = c.next((m) => m.t === 'rejected');
  c.send(msg);
  expect(await p).toEqual({ t: 'rejected', reason });
}

async function quit(c: Client): Promise<PublicState> {
  const p = c.nextState((s) => s.trial?.attempts.find((x) => x.playerId === c.playerId)?.status === 'quit');
  c.send({ t: 'quit' });
  return p;
}

function assertNoSeed(...clients: Client[]): void {
  for (const c of clients) for (const m of c.messages) expect(JSON.stringify(m)).not.toContain('"seed"');
}

const knightLen = (s: PublicState): number => {
  const m = s.trial?.mine;
  return m && m.game === 'knight-tour' ? m.path.length : -1;
};

async function knightMove(c: Client, move: unknown, length: number, clientTime?: number): Promise<PublicState> {
  const p = c.nextState((s) => knightLen(s) === length);
  c.send(clientTime === undefined ? { t: 'move', move } : { t: 'move', move, clientTime });
  const state = await p;
  await wait(PACE_MS);
  return state;
}

async function squareMove(c: Client, cell: number, value: number | null, extra: object = {}): Promise<void> {
  const p = c.next((m) => m.t === 'state');
  c.send({ t: 'move', move: { cell, value, ...extra } });
  await p;
  await wait(PACE_MS);
}

function knightOf(state: PublicState) {
  const mine = state.trial!.mine!;
  if (mine.game !== 'knight-tour') throw new Error('not a knight board');
  return { size: mine.size, start: mine.path[0]!, seed: formatKnightSeed({ size: mine.size, start: mine.path[0]! }) };
}

function squareOf(state: PublicState) {
  const mine = state.trial!.mine!;
  if (mine.game !== 'magic-square') throw new Error('not a square board');
  return { cells: mine.cells, fixed: mine.fixed, seed: formatSquareSeed({ size: mine.size, fixed: mine.cells }) };
}

describe('host and picking', () => {
  it('lets only the host pick, keeps the seed hidden and moves the host on', async () => {
    const { code, a, b } = await setup();
    const w = await join(room.origin, code, 'Cy');
    const first = lastState(a);
    expect(first.game).toBe('three-in-a-row');
    expect(first.host).toBe(a.playerId);
    expect(first.trial).toBeNull();
    expect(first.board).not.toBeNull();

    await expectReject(b, { t: 'pick', game: 'knight-tour' }, 'not-host');
    await expectReject(w, { t: 'pick', game: 'magic-square' }, 'not-host');

    const seen = b.nextState((s) => s.game === 'knight-tour');
    const knight = await pick(a, 'knight-tour');
    expect(await seen).toMatchObject({ game: 'knight-tour', board: null });
    expect(knight.trial).toMatchObject({ game: 'knight-tour', attempts: [], mine: null });
    expect(knight.trial!.size).toBeGreaterThanOrEqual(5);
    expect(knight.trial!.size).toBeLessThanOrEqual(8);
    expect(knight.trial!.round).toBeGreaterThan(1);

    const square = await pick(a, 'magic-square');
    expect(square.trial).toMatchObject({ game: 'magic-square', size: 3, attempts: [], mine: null });
    expect(square.trial!.round).toBeGreaterThan(knight.trial!.round);

    const three = await pick(a, 'three-in-a-row');
    expect(three.trial).toBeNull();
    expect(three.board).not.toBeNull();

    const bad = a.next((m) => m.t === 'error');
    a.send({ t: 'pick', game: 'chess' });
    expect(await bad).toEqual({ t: 'error', reason: 'bad-message' });

    const moved = b.nextState((s) => s.host === b.playerId);
    await a.close();
    expect((await moved).host).toBe(b.playerId);
    await pick(b, 'knight-tour');
    assertNoSeed(a, b, w);
  });
});

describe('attempts', () => {
  it('keeps each board private, hides the seed and refuses a second attempt', async () => {
    const { code, a, b } = await setup();
    const w = await join(room.origin, code, 'Watcher');
    await pick(a, 'knight-tour');

    const bSees = b.nextState((s) => s.trial!.attempts.length === 1);
    const sa = await startAttempt(a);
    const sb = await bSees;
    const info = knightOf(sa);
    expect(sa.trial!.size).toBe(info.size);
    expect(sa.trial!.mine).toEqual({ game: 'knight-tour', size: info.size, path: [info.start] });
    expect(sb.trial!.mine).toBeNull();
    await w.sync();
    expect(lastState(w).trial!.mine).toBeNull();
    const att = sa.trial!.attempts[0]!;
    expect(att).toMatchObject({ playerId: a.playerId, status: 'playing', timeMs: null, done: 1, total: info.size ** 2, voided: false });
    expect(att.startedAt).toBeLessThanOrEqual(sa.now);
    expect(Math.abs(sa.now - Date.now())).toBeLessThan(5000);

    await expectReject(a, { t: 'start' }, 'already-played');

    const target = knightTargets(info.start, info.size, new Set([info.start]))[0]!;
    await knightMove(a, { to: squareName(target, info.size) }, 2);
    const sb2 = await startAttempt(b);
    expect(sb2.trial!.attempts.map((x) => x.playerId).sort()).toEqual([a.playerId, b.playerId].sort());
    expect(knightOf(sb2).size).toBe(info.size);
    expect(sb2.trial!.mine).toMatchObject({ path: [knightOf(sb2).start] });
    expect(knightLen(lastState(a))).toBe(2);
    expect(knightLen(lastState(b))).toBe(1);
    assertNoSeed(a, b, w);
  });

  it('rejects knight moves for the right reasons', async () => {
    const { a } = await setup();
    await pick(a, 'knight-tour');
    await expectReject(a, { t: 'move', move: { to: 'a1' } }, 'no-attempt');
    await expectReject(a, { t: 'quit' }, 'no-attempt');
    const s = await startAttempt(a);
    const { size, start } = knightOf(s);

    await expectReject(a, { t: 'move', move: { to: squareName(start, size) } }, 'bad-move');
    await expectReject(a, { t: 'move', move: { to: 'z9' } }, 'bad-move');
    await expectReject(a, { t: 'move', move: 5 }, 'bad-move');
    await expectReject(a, { t: 'move' }, 'bad-move');
    const jumps = new Set(knightTargets(start, size, new Set()));
    const notJump = Array.from({ length: size * size }, (_, i) => i).find((i) => i !== start && !jumps.has(i))!;
    await expectReject(a, { t: 'move', move: { to: squareName(notJump, size) } }, 'bad-move');
    const offBoard = size < 8 ? `${'abcdefgh'[size]}1` : 'i1';
    await expectReject(a, { t: 'move', move: { to: offBoard } }, 'bad-move');

    const t1 = knightTargets(start, size, new Set([start]))[0]!;
    await knightMove(a, { to: squareName(t1, size) }, 2);
    await expectReject(a, { t: 'move', move: { to: squareName(start, size) } }, 'occupied');
    await expectReject(a, { t: 'move', move: squareName(start, size).toUpperCase() }, 'occupied');
    expect(knightLen(lastState(a))).toBe(2);

    await quit(a);
    const t2 = knightTargets(t1, size, new Set([start, t1]))[0]!;
    await expectReject(a, { t: 'move', move: { to: squareName(t2, size) } }, 'game-over');
    await expectReject(a, { t: 'quit' }, 'game-over');
    await expectReject(a, { t: 'start' }, 'already-played');
  });

  it('rejects square moves for the right reasons', async () => {
    const { a } = await setup();
    await pick(a, 'magic-square');
    await expectReject(a, { t: 'move', move: { cell: 0, value: 1 } }, 'no-attempt');
    const s = await startAttempt(a);
    const { fixed, cells } = squareOf(s);
    expect(fixed).toHaveLength(1);
    const f = fixed[0]!;
    const free = f === 0 ? 1 : 0;
    await expectReject(a, { t: 'move', move: { cell: f, value: 3 } }, 'fixed-cell');
    await expectReject(a, { t: 'move', move: { cell: f, value: null } }, 'fixed-cell');
    const bad = [{ cell: 9, value: 1 }, { cell: -1, value: 1 }, { cell: 1.5, value: 1 }, { cell: free, value: 0 }, { cell: free, value: 10 }, { cell: free, value: '3' }, { cell: free }, 'x', null];
    for (const move of bad) await expectReject(a, { t: 'move', move }, 'bad-move');
    await a.sync();
    expect(lastState(a).trial!.mine).toMatchObject({ cells });
  });

  it('refuses the 401st accepted move', async () => {
    await control('/_reset');
    const { code, a } = await setup();
    await pick(a, 'magic-square');
    const s = await startAttempt(a);
    const f = squareOf(s).fixed[0]!;
    const [c0, c1] = [0, 1, 2, 3].filter((c) => c !== f) as [number, number];
    const sockets = [a];
    for (let i = 1; i < 8; i++) {
      const extra = await Client.join(room.origin, code, 'Ann', a.token);
      open.push(extra);
      expect(extra.playerId).toBe(a.playerId);
      sockets.push(extra);
    }
    await Promise.all(
      sockets.map(async (c, k) => {
        for (let i = 0; i < 50; i++) {
          c.send({ t: 'move', move: { cell: (i + k) % 2 === 0 ? c0 : c1, value: 1 + ((i + k) % 9) } });
          await wait(PACE_MS);
        }
      }),
    );
    await wait(400);
    for (const c of sockets) await c.sync();
    for (const c of sockets) {
      expect(c.messages.filter((m) => m.t === 'rejected' || (m.t === 'error' && m.reason === 'rate-limited'))).toEqual([]);
    }

    await expectReject(sockets[0]!, { t: 'move', move: { cell: c0, value: 2 } }, 'move-limit');
    await quit(a);
    const [req] = await requestsFor(code, 1);
    expect(req!.moves).toHaveLength(400);
    assertContractRequest(req);
  }, 90_000);

  it('plays a full knight tour and reports it', async () => {
    await control('/_reset');
    const { code, a, b } = await setup();
    await pick(a, 'knight-tour');
    const s = await startAttempt(a);
    const { size, start, seed } = knightOf(s);
    const tour = knightTour(size, start)!;
    expect(tour).not.toBeNull();

    const clientTimes: (number | undefined)[] = [];
    let state = s;
    for (let i = 1; i < tour.length; i++) {
      const name = squareName(tour[i]!, size);
      const move = i === 1 ? name.toUpperCase() : { to: name };
      const ct = i % 3 === 0 ? Date.now() - 50 : undefined;
      clientTimes.push(ct);
      state = await knightMove(a, move, i + 1, ct);
    }
    const end = state.trial!.attempts[0]!;
    expect(end).toMatchObject({ status: 'won', done: size ** 2, total: size ** 2, voided: false });
    expect(end.timeMs).toBeGreaterThan(0);
    await expectReject(a, { t: 'move', move: { to: squareName(tour[1]!, size) } }, 'game-over');

    const [req] = await requestsFor(code, 1);
    assertContractRequest(req);
    expect(req).toMatchObject({ version: 1, gameId: 'knight-tour', mode: 'room', playerId: a.playerId, seed, startedAt: end.startedAt });
    expect(req!.attemptId).toContain(req!.roomId);
    expect(req!.moves).toHaveLength(tour.length - 1);
    expect(req!.moves.map((m) => m.move)).toEqual(tour.slice(1).map((t) => ({ to: squareName(t, size) })));
    expect(req!.moves.map((m) => m.clientTime)).toEqual(clientTimes);
    expect(req!.moves[0]!.serverTime).toBeGreaterThanOrEqual(req!.startedAt);
    expect(req!.result).toEqual({ won: true, timeMs: end.timeMs, score: size ** 2 });
    await b.sync();
    assertNoSeed(a, b);
  }, 120_000);

  it('ends stuck on a dead end', async () => {
    await control('/_reset');
    const { code, a } = await setup();
    await pick(a, 'knight-tour');
    const s = await startAttempt(a);
    const { size, start, seed } = knightOf(s);
    const path = stuckPath(size, start);
    let state = s;
    for (let i = 1; i < path.length; i++) state = await knightMove(a, { to: squareName(path[i]!, size) }, i + 1);
    expect(state.trial!.attempts[0]).toMatchObject({ status: 'stuck', done: path.length });
    await expectReject(a, { t: 'move', move: { to: squareName(path[1]!, size) } }, 'game-over');
    const [req] = await requestsFor(code, 1);
    assertContractRequest(req);
    expect(req).toMatchObject({ seed, result: { won: false, score: path.length } });
    expect(req!.moves).toHaveLength(path.length - 1);
  }, 90_000);

  it('quits with no moves and with moves', async () => {
    await control('/_reset');
    const { code, a, b } = await setup();
    await pick(a, 'knight-tour');
    const sa = await startAttempt(a);
    const sb = await startAttempt(b);
    const ka = knightOf(sa);
    const kb = knightOf(sb);

    const afterA = await quit(a);
    expect(afterA.trial!.attempts.find((x) => x.playerId === a.playerId)).toMatchObject({ status: 'quit', timeMs: 0, done: 1 });

    const t = knightTargets(kb.start, kb.size, new Set([kb.start]))[0]!;
    await knightMove(b, { to: squareName(t, kb.size) }, 2, Date.now());
    const afterB = (await quit(b)).trial!.attempts.find((x) => x.playerId === b.playerId)!;
    expect(afterB).toMatchObject({ status: 'quit', done: 2 });

    const reqs = await requestsFor(code, 2);
    for (const r of reqs) assertContractRequest(r);
    const ra = reqs.find((r) => r.playerId === a.playerId)!;
    const rb = reqs.find((r) => r.playerId === b.playerId)!;
    expect(ra).toMatchObject({ seed: ka.seed, moves: [], result: { won: false, timeMs: 0, score: 1 } });
    expect(rb.seed).toBe(kb.seed);
    expect(rb.moves).toHaveLength(1);
    expect(rb.moves[0]!.move).toEqual({ to: squareName(t, kb.size) });
    expect(rb.moves[0]!.clientTime).toBeGreaterThan(0);
    expect(rb.result).toEqual({ won: false, timeMs: afterB.timeMs, score: 2 });
    expect(rb.result.timeMs).toBe(rb.moves[0]!.serverTime - rb.startedAt);
    expect(ra.attemptId).not.toBe(rb.attemptId);
    expect(ra.roomId).toBe(rb.roomId);
  });

  it('solves a magic square with an overwrite and a clear', async () => {
    await control('/_reset');
    const { code, a } = await setup();
    await pick(a, 'magic-square');
    const s = await startAttempt(a);
    const { cells, fixed, seed } = squareOf(s);
    expect(seed).toMatch(/^3:[0-8]=[1-9]$/);
    const f = fixed[0]!;
    expect(f).not.toBe(4);
    expect(seed).toBe(`3:${f}=${cells[f]}`);
    const solution = squareSolution(cells, fixed);
    expect(solution[f]).toBe(cells[f]);
    const openCells = solution.map((_, c) => c).filter((c) => c !== f);
    const [c0, c1, ...rest] = openCells as [number, number, ...number[]];
    const last = rest.at(-1)!;
    const wrong = solution[c0]! === 9 ? 8 : solution[c0]! + 1;

    await squareMove(a, c0, wrong, { junk: 'x' });
    await squareMove(a, c0, solution[c0]!);
    await squareMove(a, c1, solution[c1]!);
    await squareMove(a, c1, null);
    await squareMove(a, c1, solution[c1]!);
    for (const c of rest.slice(0, -1)) await squareMove(a, c, solution[c]!);
    expect(lastState(a).trial!.attempts[0]).toMatchObject({ status: 'playing', done: 8 });
    const win = a.nextState((x) => x.trial!.attempts[0]?.status === 'won');
    a.send({ t: 'move', move: { cell: last, value: solution[last] } });
    const end = (await win).trial!;
    expect(end.attempts[0]).toMatchObject({ status: 'won', done: 9, total: 9, voided: false });
    expect(end.mine).toMatchObject({ game: 'magic-square', cells: solution, fixed: [f] });

    const [req] = await requestsFor(code, 1);
    assertContractRequest(req);
    expect(req).toMatchObject({ gameId: 'magic-square', mode: 'room', version: 1, seed, playerId: a.playerId });
    expect(req!.moves).toHaveLength(5 + rest.length);
    expect(req!.moves[0]!.move).toEqual({ cell: c0, value: wrong });
    expect(req!.moves[3]!.move).toEqual({ cell: c1, value: null });
    expect(req!.result).toEqual({ won: true, timeMs: req!.moves.at(-1)!.serverTime - req!.startedAt });
    expect('score' in req!.result).toBe(false);
    assertNoSeed(a);
  }, 60_000);
});

describe('rounds', () => {
  it('refuses a new round while another online player plays and allows it after', async () => {
    await control('/_reset');
    const { code, a, b } = await setup();
    await pick(a, 'knight-tour');
    const first = lastState(a).trial!;
    await startAttempt(b);
    await expectReject(a, { t: 'reset' }, 'game-in-progress');
    await expectReject(a, { t: 'pick', game: 'magic-square' }, 'game-in-progress');
    await expectReject(a, { t: 'pick', game: 'knight-tour' }, 'game-in-progress');
    await expectReject(b, { t: 'reset' }, 'not-host');

    await quit(b);
    const next = b.nextState((s) => s.trial!.round > first.round);
    a.send({ t: 'reset' });
    const state = await next;
    expect(state.game).toBe('knight-tour');
    expect(state.trial!.attempts).toEqual([]);
    expect(state.trial!.mine).toBeNull();
    const again = await startAttempt(b);
    expect(again.trial!.attempts).toHaveLength(1);
    await requestsFor(code, 1);
  });

  it('holds the attempt of an offline player for the grace period, then sends it as quit', async () => {
    await control('/_reset');
    const { code, a, b } = await setup();
    await pick(a, 'knight-tour');
    const sb = await startAttempt(b);
    const info = knightOf(sb);
    const gone = a.nextState((s) => s.players.find((p) => p.id === b.playerId)?.online === false);
    await b.close();
    await gone;
    const held = a.next((m) => m.t === 'rejected' && m.reason === 'game-in-progress');
    a.send({ t: 'reset' });
    await held;
    await wait(450);
    const next = a.nextState((s) => s.trial!.round > sb.trial!.round);
    a.send({ t: 'reset' });
    await next;
    const [req] = await requestsFor(code, 1);
    assertContractRequest(req);
    expect(req).toMatchObject({ playerId: b.playerId, seed: info.seed, moves: [], result: { won: false, timeMs: 0, score: 1 } });
  });

  it('closes offline attempts when the host picks another game', async () => {
    await control('/_reset');
    const { code, a, b } = await setup();
    await pick(a, 'magic-square');
    await startAttempt(b);
    const gone = a.nextState((s) => s.players.find((p) => p.id === b.playerId)?.online === false);
    await b.close();
    await gone;
    await wait(450);
    await pick(a, 'knight-tour');
    const [req] = await requestsFor(code, 1);
    expect(req).toMatchObject({ gameId: 'magic-square', playerId: b.playerId, result: { won: false, timeMs: 0 } });
    assertContractRequest(req);
  });
});

describe('verdicts', () => {
  async function quitFresh(c: Client): Promise<void> {
    await startAttempt(c);
    await quit(c);
  }

  it('voids only rejected attempts and stores every verdict', async () => {
    await control('/_reset');
    await control('/_config', { body: { verdict: 'reject', reasons: ['replay:test'] } });
    const { code, a, b } = await setup();
    await pick(a, 'knight-tour');
    const voided = b.nextState((s) => s.trial!.attempts.some((x) => x.voided));
    await quitFresh(a);
    const state = await voided;
    expect(state.trial!.attempts).toMatchObject([{ playerId: a.playerId, status: 'quit', voided: true }]);

    await control('/_config', { body: { verdict: 'suspect', reasons: ['example:suspect'] } });
    await quitFresh(b);
    const stored = await waitReviews(room.origin, code, 2);
    const ra = stored.find((r) => r.player_id === a.playerId)!;
    const rb = stored.find((r) => r.player_id === b.playerId)!;
    expect(ra).toMatchObject({ verdict: 'reject', source: 'service' });
    expect(reasonsOf(ra)).toEqual(['replay:test']);
    expect(rb).toMatchObject({ verdict: 'suspect', source: 'service' });
    expect(reasonsOf(rb)).toEqual(['example:suspect']);
    expect(ra.attempt_id).not.toBe(rb.attempt_id);
    expect(typeof ra.round).toBe('number');
    expect(typeof ra.at).toBe('number');

    const view = await fresh(code);
    const byPlayer = new Map(view.trial!.attempts.map((x) => [x.playerId, x.voided]));
    expect(byPlayer.get(a.playerId)).toBe(true);
    expect(byPlayer.get(b.playerId)).toBe(false);
  });

  it('keeps an ok verdict unvoided', async () => {
    await control('/_reset');
    const { code, a } = await setup();
    await pick(a, 'magic-square');
    await quitFresh(a);
    const [r] = await waitReviews(room.origin, code, 1);
    expect(r).toMatchObject({ verdict: 'ok', source: 'service', player_id: a.playerId });
    expect(reasonsOf(r!)).toEqual([]);
    expect((await fresh(code)).trial!.attempts[0]!.voided).toBe(false);
  });

  it('falls back to ok when the anticheat fails', async () => {
    await control('/_reset');
    await control('/_config', { status: 500, body: 'boom' });
    const { code, a } = await setup();
    await pick(a, 'knight-tour');
    await quitFresh(a);
    const [r] = await waitReviews(room.origin, code, 1);
    expect(r).toMatchObject({ verdict: 'ok', source: 'fallback' });
    expect((await fresh(code)).trial!.attempts[0]!.voided).toBe(false);
  });

  it('falls back to ok when the verdict is malformed', async () => {
    await control('/_reset');
    await control('/_config', { body: { verdict: 'banana', reasons: [] } });
    const { code, a } = await setup();
    await pick(a, 'knight-tour');
    await quitFresh(a);
    expect((await waitReviews(room.origin, code, 1))[0]).toMatchObject({ verdict: 'ok', source: 'fallback' });
  });

  it('never blocks the game while the anticheat is slow, then falls back', async () => {
    await control('/_reset');
    await control('/_config', { delayMs: 3000, body: { verdict: 'reject', reasons: ['late'] } });
    const { code, a, b } = await setup();
    await pick(a, 'knight-tour');
    const sb = await startAttempt(b);
    await startAttempt(a);
    const t0 = Date.now();
    await quit(a);
    const { size, start } = knightOf(sb);
    const to = squareName(knightTargets(start, size, new Set([start]))[0]!, size);
    await knightMove(b, { to }, 2);
    expect(Date.now() - t0).toBeLessThan(2000);
    const [r] = await waitReviews(room.origin, code, 1, 6000);
    expect(r).toMatchObject({ verdict: 'ok', source: 'fallback', player_id: a.playerId });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1800);
    await wait(1500);
    expect((await fresh(code)).trial!.attempts.find((x) => x.playerId === a.playerId)!.voided).toBe(false);
  }, 30_000);

  it('falls back when no anticheat service is running', async () => {
    const { code, a } = await setup(orphan.origin);
    await pick(a, 'knight-tour');
    await startAttempt(a);
    await quit(a);
    const [r] = await waitReviews(orphan.origin, code, 1, 10_000);
    expect(r).toMatchObject({ verdict: 'ok', source: 'fallback' });
  }, 30_000);
});

describe('reviews endpoint', () => {
  it('is hidden without DEBUG_REVIEWS', async () => {
    const code = await createRoom(plain.origin);
    expect((await fetch(`${plain.origin}/api/rooms/${code}/reviews`)).status).toBe(404);
    expect((await fetch(`${plain.origin}/api/rooms/ZZZZ/reviews`)).status).toBe(404);
  });

  it('is a GET-only list with DEBUG_REVIEWS', async () => {
    const code = await createRoom(room.origin);
    expect(await reviewsOf(room.origin, code)).toEqual([]);
    expect((await fetch(`${room.origin}/api/rooms/${code}/reviews`, { method: 'POST' })).status).toBe(405);
  });
});
