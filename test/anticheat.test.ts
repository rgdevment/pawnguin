import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnticheatRequest } from '../src/anticheat/contract';
import { Client, createRoom, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';

interface Recorded {
  method: string;
  contentType: string | null;
  body: AnticheatRequest;
}

let fake: TestWorker;
let room: TestWorker;
const dirs: string[] = [];
const open: Client[] = [];

beforeAll(async () => {
  dirs.push(makePersistDir(), makePersistDir(), makePersistDir());
  // Private dev registry: keeps these workers away from any `wrangler dev` the developer has running.
  // The fake must be up first: the room worker resolves the service binding through the local dev registry.
  fake = await startTestWorker(dirs[0]!, 'test/fixtures/anticheat/wrangler.jsonc', dirs[2]);
  room = await startTestWorker(dirs[1]!, 'wrangler.jsonc', dirs[2]);
});

afterAll(async () => {
  await Promise.all(open.map((c) => c.close().catch(() => {})));
  await room?.stop();
  await fake?.stop();
  dirs.forEach(removeDir);
});

const control = (path: string, body?: unknown) =>
  fetch(`${fake.origin}${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) });
const recorded = async () => (await (await control('/_requests')).json()) as Recorded[];

async function waitForRequests(n: number, timeoutMs = 8000): Promise<Recorded[]> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await recorded();
    if (got.length >= n) return got;
    if (Date.now() > end) throw new Error(`only ${got.length} of ${n} requests arrived`);
    await wait(50);
  }
}

async function table() {
  const code = await createRoom(room.origin);
  const join = async (name: string) => {
    const c = await Client.join(room.origin, code, name);
    open.push(c);
    return c;
  };
  const a = await join('Ann');
  const b = await join('Bob');
  a.send({ t: 'sit' });
  b.send({ t: 'sit' });
  await b.nextState((s) => s.seats.every((x) => x !== null));
  return { code, a, b };
}

describe('anticheat service binding (end to end)', () => {
  it('sends exactly one request per player when a round ends', async () => {
    await control('/_reset');
    const { a, b } = await table();
    const clientTime = Date.now() - 123;
    const plan: [Client, number, number?][] = [[a, 0, clientTime], [b, 3], [a, 1, clientTime + 10], [b, 4], [a, 2]];
    const times: number[] = [];
    for (const [who, cell, ct] of plan) {
      who.send(ct === undefined ? { t: 'move', move: { cell } } : { t: 'move', move: { cell }, clientTime: ct });
      const s = await b.nextState((x) => x.board!.cells[cell] !== null);
      times.push(s.board!.lastMoveAt!);
    }
    const reqs = await waitForRequests(2);
    await wait(300);
    expect(await recorded()).toHaveLength(2);

    for (const r of reqs) {
      expect(r.method).toBe('POST');
      expect(r.contentType).toBe('application/json');
      expect(r.body).toMatchObject({ version: 1, gameId: 'three-in-a-row', mode: 'room' });
    }
    const [ra, rb] = [a, b].map((c) => reqs.find((r) => r.body.playerId === c.playerId)!.body) as [AnticheatRequest, AnticheatRequest];
    expect(ra).toBeDefined();
    expect(rb).toBeDefined();
    expect(ra.roomId).toBe(rb.roomId);
    expect(ra.roomId).toBeTruthy();
    expect(ra.attemptId).not.toBe(rb.attemptId);
    expect(ra.startedAt).toBeLessThanOrEqual(times[0]!);
    expect(rb.startedAt).toBe(ra.startedAt);

    expect(ra.moves.map((m) => m.move)).toEqual([{ cell: 0 }, { cell: 1 }, { cell: 2 }]);
    expect(rb.moves.map((m) => m.move)).toEqual([{ cell: 3 }, { cell: 4 }]);
    expect(ra.moves.map((m) => m.serverTime)).toEqual([times[0], times[2], times[4]]);
    expect(rb.moves.map((m) => m.serverTime)).toEqual([times[1], times[3]]);
    for (const m of [...ra.moves, ...rb.moves]) expect(m.serverTime).toBeGreaterThanOrEqual(ra.startedAt);
    expect(ra.moves.map((m) => m.clientTime)).toEqual([clientTime, clientTime + 10, undefined]);
    expect(rb.moves.every((m) => !('clientTime' in m))).toBe(true);

    expect(ra.result).toEqual({ won: true, timeMs: times[4]! - ra.startedAt });
    expect(rb.result).toEqual({ won: false, timeMs: times[3]! - rb.startedAt });
  });

  it('sends a draw as not won by either player', async () => {
    await control('/_reset');
    const { a, b } = await table();
    let last = 0;
    for (const [i, cell] of [0, 1, 2, 4, 3, 5, 7, 6, 8].entries()) {
      (i % 2 === 0 ? a : b).send({ t: 'move', move: { cell } });
      last = (await b.nextState((s) => s.board!.cells[cell] !== null)).board!.lastMoveAt!;
    }
    const reqs = await waitForRequests(2);
    const ra = reqs.find((r) => r.body.playerId === a.playerId)!.body;
    const rb = reqs.find((r) => r.body.playerId === b.playerId)!.body;
    expect(ra.result).toEqual({ won: false, draw: true, timeMs: last - ra.startedAt });
    expect(rb.result).toMatchObject({ won: false, draw: true });
  });

  it('does not review rejected moves or unfinished rounds', async () => {
    await control('/_reset');
    const { a, b } = await table();
    a.send({ t: 'move', move: { cell: 0 } });
    await b.nextState((s) => s.board!.moves === 1);
    a.send({ t: 'move', move: { cell: 1 } }); // not your turn
    await a.next((m) => m.t === 'rejected');
    await wait(500);
    expect(await recorded()).toHaveLength(0);
  });

  it('never blocks the game while the anticheat is slow', async () => {
    await control('/_reset');
    await control('/_config', { delayMs: 3000 });
    const { a, b } = await table();
    const plan: [Client, number][] = [[a, 0], [b, 3], [a, 1], [b, 4], [a, 2]];
    for (const [who, cell] of plan) {
      who.send({ t: 'move', move: { cell } });
      await b.nextState((s) => s.board!.cells[cell] !== null);
    }
    const t0 = Date.now();
    const round2 = b.nextState((s) => s.board!.round === 2);
    a.send({ t: 'reset' });
    await round2;
    b.send({ t: 'move', move: { cell: 4 } }); // seat 0 is a, so b is out of turn
    await b.next((m) => m.t === 'rejected' && m.reason === 'not-your-turn');
    const moved = b.nextState((s) => s.board!.moves === 1);
    a.send({ t: 'move', move: { cell: 4 } });
    const s = await moved;
    expect(s.board!.cells[4]).toBe(0);
    expect(Date.now() - t0).toBeLessThan(2000); // well before the fake answers
  });

  it('survives a failing anticheat', async () => {
    await control('/_reset');
    await control('/_config', { status: 500, body: 'boom' });
    const { a, b } = await table();
    const plan: [Client, number][] = [[a, 0], [b, 3], [a, 1], [b, 4], [a, 2]];
    for (const [who, cell] of plan) {
      who.send({ t: 'move', move: { cell } });
      await b.nextState((s) => s.board!.cells[cell] !== null);
    }
    await waitForRequests(2);
    const next = b.nextState((s) => s.board!.round === 2);
    b.send({ t: 'reset' });
    await next;
  });

  it('marks only the player who made the winning move as the winner after a seat takeover', async () => {
    await control('/_reset');
    const { code, a, b } = await table();
    const w = await Client.join(room.origin, code, 'Newcomer');
    open.push(w);
    for (const [who, cell] of [[a, 0], [b, 3], [a, 1], [b, 4]] as [Client, number][]) {
      who.send({ t: 'move', move: { cell } });
      await b.nextState((x) => x.board!.cells[cell] !== null);
    }
    // Ann leaves mid-round; the newcomer takes her (offline) seat and completes her line.
    const gone = b.nextState((x) => x.players.find((p) => p.id === a.playerId)?.online === false);
    await a.close();
    await gone;
    const held = w.next((m) => m.t === 'rejected' && m.reason === 'seat-held');
    w.send({ t: 'sit' });
    await held;
    await wait(450);
    const seated = b.nextState((x) => x.seats[0] === w.playerId);
    w.send({ t: 'sit' });
    await seated;
    w.send({ t: 'move', move: { cell: 2 } });
    const end = await b.nextState((x) => x.board!.outcome !== null);
    expect(end.board!.outcome).toMatchObject({ kind: 'win', seat: 0 });

    const reqs = await waitForRequests(3);
    await wait(300);
    const all = await recorded();
    expect(all).toHaveLength(3);
    const won = (id: string) => reqs.find((r) => r.body.playerId === id)!.body.result.won;
    expect(won(w.playerId)).toBe(true);
    expect(won(a.playerId)).toBe(false);
    expect(won(b.playerId)).toBe(false);
    expect(reqs.find((r) => r.body.playerId === a.playerId)!.body.moves.map((m) => m.move)).toEqual([{ cell: 0 }, { cell: 1 }]);
    expect(reqs.find((r) => r.body.playerId === w.playerId)!.body.moves.map((m) => m.move)).toEqual([{ cell: 2 }]);
  });

  it('forwards accepted moves as the parsed move, without extra fields', async () => {
    await control('/_reset');
    const { a, b } = await table();
    const plan: [Client, unknown][] = [[a, { cell: 0, junk: 'x', playerId: 'evil' }], [b, { cell: 3 }], [a, { cell: 1 }], [b, { cell: 4 }], [a, { cell: 2 }]];
    for (const [who, move] of plan) {
      who.send({ t: 'move', move });
      await b.nextState((s) => s.board!.cells[(move as { cell: number }).cell] !== null);
    }
    const reqs = await waitForRequests(2);
    const ra = reqs.find((r) => r.body.playerId === a.playerId)!.body;
    expect(ra.moves.map((m) => m.move)).toEqual([{ cell: 0 }, { cell: 1 }, { cell: 2 }]);
  });
});
