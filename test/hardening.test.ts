import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerMessage } from '../src/shared/protocol';
import { Client, createRoom, makePersistDir, rateLimitWindow, removeDir, startTestWorker, rawSocket, wait, type TestWorker } from './helpers';

let tw: TestWorker; // limiters lifted
let limited: TestWorker; // production limiter values
const dirs: string[] = [];
const open: Client[] = [];

beforeAll(async () => {
  dirs.push(makePersistDir(), makePersistDir());
  tw = await startTestWorker(dirs[0]!);
  limited = await startTestWorker(dirs[1]!, 'wrangler.jsonc', undefined, { productionLimits: true });
});

afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => {})));
  await limited?.stop();
  await tw?.stop();
  dirs.forEach(removeDir);
});

async function join(code: string, name: string): Promise<Client> {
  const c = await Client.join(tw.origin, code, name);
  open.push(c);
  return c;
}

const isRejected = (reason: string) => (m: ServerMessage) => m.t === 'rejected' && m.reason === reason;

describe('HTTP rate limits (production values)', () => {
  const create = (ip: string) => fetch(`${limited.origin}/api/rooms`, { method: 'POST', headers: { 'cf-connecting-ip': ip } });

  it('allows 10 creates per minute per IP and answers 429 rate-limited on the 11th', async () => {
    const windowEnd = await rateLimitWindow(5_000);
    for (let i = 0; i < 10; i++) expect((await create('203.0.113.1')).status, `create ${i + 1}`).toBe(201);
    const res = await create('203.0.113.1');
    expect(Date.now(), 'burst outlived its rate-limit window').toBeLessThan(windowEnd);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate-limited' });
    // Another IP is unaffected.
    expect((await create('203.0.113.2')).status).toBe(201);
  }, 60_000);

  it('limits lookups to 300 per minute per IP', async () => {
    const get = (ip: string) => fetch(`${limited.origin}/api/rooms/ZZZZ`, { headers: { 'cf-connecting-ip': ip } });
    const windowEnd = await rateLimitWindow(20_000);
    for (let i = 0; i < 300; i++) expect((await get('203.0.113.50')).status, `lookup ${i + 1}`).toBe(404);
    const res = await get('203.0.113.50');
    expect(Date.now(), 'burst outlived its rate-limit window').toBeLessThan(windowEnd);
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate-limited' });
    expect((await get('203.0.113.51')).status).toBe(404);
  }, 60_000);
});

describe('bad percent-encoding', () => {
  it('answers 400 bad-code, not 500', async () => {
    for (const path of ['%E0%A4%A', '%', '%ZZ', 'AB%']) {
      const res = await fetch(`${tw.origin}/api/rooms/${path}`);
      expect(res.status, path).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad-code' });
    }
  });
});

describe('per-socket message rate limit', () => {
  it('drops a burst with rate-limited errors and recovers after a pause', async () => {
    const code = await createRoom(tw.origin);
    const c = await join(code, 'Flooder');
    const before = c.messages.length;
    for (let i = 0; i < 40; i++) c.send({ t: 'stand' });
    await wait(1000);
    const burst = c.messages.slice(before);
    const limitedCount = burst.filter((m) => m.t === 'error' && m.reason === 'rate-limited').length;
    const rejectedCount = burst.filter(isRejected('not-seated')).length;
    expect(limitedCount).toBe(1); // one warning per exhaustion, not one per dropped frame
    expect(rejectedCount).toBeLessThanOrEqual(25);
    expect(rejectedCount).toBeGreaterThanOrEqual(15);
    expect(rejectedCount + limitedCount).toBeLessThan(40); // the rest were dropped silently
    await wait(1500);
    const p = c.next(isRejected('not-seated'));
    c.send({ t: 'stand' });
    await p;
  });
});

describe('seats', () => {
  it('rejects moves with waiting-for-players while a seat is empty', async () => {
    const code = await createRoom(tw.origin);
    const a = await join(code, 'Ann');
    const w = await join(code, 'Watcher');
    a.send({ t: 'sit' });
    await w.nextState((s) => s.seats[0] !== null);
    const p = a.next(isRejected('waiting-for-players'));
    a.send({ t: 'move', move: { cell: 0 } });
    await p;
    // Watchers are still "not-seated" first.
    const pw = w.next(isRejected('not-seated'));
    w.send({ t: 'move', move: { cell: 0 } });
    await pw;
    const b = await join(code, 'Bob');
    b.send({ t: 'sit' });
    await a.nextState((s) => s.seats.every((x) => x !== null));
    const moved = b.nextState((s) => s.board!.moves === 1);
    a.send({ t: 'move', move: { cell: 0 } });
    expect((await moved).board!.cells[0]).toBe(0);
  });

  async function offlineTable() {
    const code = await createRoom(tw.origin);
    const a = await join(code, 'Ann');
    const b = await join(code, 'Bob');
    const w = await join(code, 'Watcher');
    a.send({ t: 'sit' });
    b.send({ t: 'sit' });
    await w.nextState((s) => s.seats.every((x) => x !== null));
    const full = w.next(isRejected('no-free-seat'));
    w.send({ t: 'sit' });
    await full;
    const gone = w.nextState((s) => s.players.find((p) => p.id === a.playerId)?.online === false);
    await a.close();
    await gone;
    return { code, a, b, w };
  }

  it('holds an offline owner\'s seat during the grace, then lets a sitter take it', async () => {
    const { b, w } = await offlineTable();
    const held = w.next(isRejected('seat-held'));
    w.send({ t: 'sit' });
    await held;
    await wait(450);
    const taken = b.nextState((s) => s.seats[0] === w.playerId);
    w.send({ t: 'sit' });
    expect((await taken).seats).toEqual([w.playerId, b.playerId]);
  });

  it('keeps the seat when the owner reconnects within the grace', async () => {
    const { code, a, b, w } = await offlineTable();
    const a2 = await Client.join(tw.origin, code, 'Ann', a.token);
    open.push(a2);
    expect(a2.playerId).toBe(a.playerId);
    await wait(450); // past the grace: the owner is back, so the seat is not up for grabs
    const full = w.next(isRejected('no-free-seat'));
    w.send({ t: 'sit' });
    await full;
    const s = await b.nextState((x) => x.seats[0] === a.playerId).catch(() => null);
    expect(s).toBeNull(); // no change was broadcast
  });

  it('ignores a reset before the first move and allows it after the round ended', async () => {
    const code = await createRoom(tw.origin);
    const a = await join(code, 'Ann');
    const b = await join(code, 'Bob');
    a.send({ t: 'sit' });
    b.send({ t: 'sit' });
    await b.nextState((s) => s.seats.every((x) => x !== null));
    const same = b.nextState();
    a.send({ t: 'reset' }); // no moves yet
    expect((await same).board!.round).toBe(1);
    a.send({ t: 'move', move: { cell: 0 } });
    await b.nextState((s) => s.board!.moves === 1);
    const p = b.next(isRejected('game-in-progress'));
    b.send({ t: 'reset' });
    await p;
    // Finish the round: a wins on 0,1,2.
    for (const [who, cell] of [[b, 3], [a, 1], [b, 4], [a, 2]] as [Client, number][]) {
      who.send({ t: 'move', move: { cell } });
      await a.nextState((s) => s.board!.cells[cell] !== null);
    }
    const r2 = a.nextState((s) => s.board!.round === 2);
    b.send({ t: 'reset' });
    await r2;
  });
});

describe('room-full', () => {
  it('closes with 4403 on the socket cap and on the player cap, and prunes before refusing', async () => {
    const code = await createRoom(tw.origin);
    const seated = await join(code, 'Seated');
    seated.send({ t: 'sit' });
    const crowd: Client[] = [];
    for (let i = 0; i < 63; i++) crowd.push(await join(code, `P${i}`)); // 64 sockets online

    // Socket cap: the upgrade succeeds, then the room says room-full and closes.
    const extra = await rawSocket(tw.origin, `/api/rooms/${code}/ws`);
    expect(extra.texts.map((t) => JSON.parse(t))).toEqual([{ t: 'error', reason: 'room-full' }]);
    expect(extra.closeCode).toBe(4403);

    // Player cap: 63 sockets + the seated owner offline = 64 players, none prunable.
    await seated.close();
    await wait(300);
    const over = await rawSocket(tw.origin, `/api/rooms/${code}/ws`, JSON.stringify({ t: 'hello', name: 'Over' }));
    expect(over.texts.map((t) => JSON.parse(t))).toEqual([{ t: 'error', reason: 'room-full' }]);
    expect(over.closeCode).toBe(4403);

    // Once the crowd leaves, offline unseated players are pruned and a newcomer fits.
    await Promise.all(crowd.map((c) => c.close()));
    await wait(300);
    const late = await join(code, 'Late');
    const welcome = late.messages.find((m) => m.t === 'welcome');
    if (welcome?.t !== 'welcome') throw new Error('no welcome');
    expect(welcome.state.players.map((p) => p.name).sort()).toEqual(['Late', 'Seated']);
    expect(welcome.state.seats.filter((x) => x !== null)).toHaveLength(1);
  }, 60_000);
});
