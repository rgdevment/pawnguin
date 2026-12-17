import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerMessage } from '../src/shared/protocol';
import { Client, createRoom, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';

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
    for (let i = 0; i < 10; i++) expect((await create('203.0.113.1')).status, `create ${i + 1}`).toBe(201);
    const res = await create('203.0.113.1');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate-limited' });
    // Another IP is unaffected.
    expect((await create('203.0.113.2')).status).toBe(201);
  });

  it('limits lookups to 300 per minute per IP', async () => {
    const get = (ip: string) => fetch(`${limited.origin}/api/rooms/ZZZZ`, { headers: { 'cf-connecting-ip': ip } });
    for (let i = 0; i < 300; i++) expect((await get('203.0.113.50')).status, `lookup ${i + 1}`).toBe(404);
    const res = await get('203.0.113.50');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: 'rate-limited' });
    expect((await get('203.0.113.51')).status).toBe(404);
  });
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
    expect(limitedCount).toBeGreaterThanOrEqual(10);
    expect(rejectedCount).toBeLessThanOrEqual(25);
    expect(rejectedCount + limitedCount).toBe(40);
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
    const moved = b.nextState((s) => s.board.moves === 1);
    a.send({ t: 'move', move: { cell: 0 } });
    expect((await moved).board.cells[0]).toBe(0);
  });

  it('lets a sitter take a seat whose owner is offline; online owners keep theirs', async () => {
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
    const taken = b.nextState((s) => s.seats[0] === w.playerId);
    w.send({ t: 'sit' });
    const s = await taken;
    expect(s.seats).toEqual([w.playerId, b.playerId]);
  });
});

describe('player cap', () => {
  it('prunes offline unseated players before refusing a 65th', async () => {
    const code = await createRoom(tw.origin);
    const seated = await join(code, 'Seated');
    seated.send({ t: 'sit' });
    const crowd: Client[] = [];
    for (let i = 0; i < 63; i++) crowd.push(await join(code, `P${i}`));
    // 64 players, all online: the 65th is refused (sockets are also capped at 64, so use a closed-then-new one).
    await Promise.all(crowd.map((c) => c.close()));
    await seated.close();
    await wait(300);
    const late = await join(code, 'Late'); // would be the 65th without pruning
    const welcome = late.messages.find((m) => m.t === 'welcome');
    if (welcome?.t !== 'welcome') throw new Error('no welcome');
    const names = welcome.state.players.map((p) => p.name).sort();
    expect(names).toEqual(['Late', 'Seated']); // offline unseated pruned, offline seated kept
    expect(welcome.state.seats.filter((x) => x !== null)).toHaveLength(1);
  }, 60_000);
});
