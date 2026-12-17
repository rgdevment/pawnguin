import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PublicState, ServerMessage } from '../src/shared/protocol';
import { Client, createRoom, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';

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

async function join(code: string, name: string, token?: string): Promise<Client> {
  const c = await Client.join(tw.origin, code, name, token);
  open.push(c);
  return c;
}

/** Latest state as the room sees it, via a fresh watcher. */
async function snapshot(code: string): Promise<PublicState> {
  const c = await Client.open(tw.origin, code);
  open.push(c);
  c.send({ t: 'hello', name: 'snap' });
  const w = await c.next((m) => m.t === 'welcome');
  await c.close();
  if (w.t !== 'welcome') throw new Error('unreachable');
  return w.state;
}

/** Room with two seated players (a, b) and one watcher (w). */
async function table() {
  const code = await createRoom(tw.origin);
  const a = await join(code, 'Ann');
  const b = await join(code, 'Bob');
  const w = await join(code, 'Watcher');
  a.send({ t: 'sit' });
  b.send({ t: 'sit' });
  await w.nextState((s) => s.seats.every((x) => x !== null));
  return { code, a, b, w };
}

const isRejected = (reason: string) => (m: ServerMessage) => m.t === 'rejected' && m.reason === reason;

describe('HTTP api', () => {
  it('creates and finds a room', async () => {
    const res = await fetch(`${tw.origin}/api/rooms`, { method: 'POST' });
    expect(res.status).toBe(201);
    const { code } = (await res.json()) as { code: string };
    expect(code).toMatch(/^[2-9A-HJ-NP-Z]{4}$/);
    const get = await fetch(`${tw.origin}/api/rooms/${code}`);
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ code });
    const lower = await fetch(`${tw.origin}/api/rooms/${code.toLowerCase()}`);
    expect(lower.status).toBe(200);
  });
  it('404 for unknown code, 400 for malformed, 405 for wrong method', async () => {
    expect((await fetch(`${tw.origin}/api/rooms/ZZZZ`)).status).toBe(404);
    expect((await fetch(`${tw.origin}/api/rooms/abc`)).status).toBe(400);
    expect((await fetch(`${tw.origin}/api/rooms/AB0O`)).status).toBe(400);
    expect((await fetch(`${tw.origin}/api/rooms`)).status).toBe(405);
    expect((await fetch(`${tw.origin}/api/rooms`, { method: 'PUT' })).status).toBe(405);
    const code = await createRoom(tw.origin);
    expect((await fetch(`${tw.origin}/api/rooms/${code}`, { method: 'DELETE' })).status).toBe(405);
  });
  it('refuses a websocket upgrade to an unknown room', async () => {
    await expect(Client.open(tw.origin, 'ZZZY')).rejects.toThrow();
  });
  it('plain GET on /ws is refused with 426', async () => {
    const code = await createRoom(tw.origin);
    expect((await fetch(`${tw.origin}/api/rooms/${code}/ws`)).status).toBe(426);
  });
});

describe('protocol handling', () => {
  it('requires hello first', async () => {
    const code = await createRoom(tw.origin);
    for (const msg of [{ t: 'sit' }, { t: 'move', move: { cell: 0 } }, { t: 'reset' }, { t: 'stand' }]) {
      const c = await Client.open(tw.origin, code);
      open.push(c);
      c.send(msg);
      expect(await c.next((m) => m.t === 'error')).toEqual({ t: 'error', reason: 'hello-first' });
    }
  });
  it('rejects a bad name', async () => {
    const code = await createRoom(tw.origin);
    const c = await Client.open(tw.origin, code);
    open.push(c);
    c.send({ t: 'hello', name: '   ' });
    expect(await c.next((m) => m.t === 'error')).toEqual({ t: 'error', reason: 'bad-name' });
  });
  it('survives malformed JSON and oversized frames', async () => {
    const { a, b } = await table();
    a.send('{not json');
    expect(await a.next((m) => m.t === 'error')).toEqual({ t: 'error', reason: 'bad-message' });
    a.send(JSON.stringify({ t: 'move', move: { cell: 0 }, pad: 'x'.repeat(2100) }));
    expect(await a.next((m) => m.t === 'error')).toEqual({ t: 'error', reason: 'too-large' });
    // 2048 bytes in multibyte characters is measured in bytes, not chars.
    a.send(JSON.stringify({ t: 'hello', name: 'é'.repeat(1100) }));
    expect(await a.next((m) => m.t === 'error')).toEqual({ t: 'error', reason: 'too-large' });
    // Still works.
    a.send({ t: 'move', move: { cell: 0 } });
    const s = await b.nextState((x) => x.board!.moves === 1);
    expect(s.board!.cells[0]).toBe(0);
  });
  it('answers the ping auto-response', async () => {
    const code = await createRoom(tw.origin);
    const c = await join(code, 'Pinger');
    c.send('{"t":"ping"}');
    expect(await c.next((m) => (m as { t: string }).t === 'pong')).toEqual({ t: 'pong' });
  });
});

describe('gameplay', () => {
  it('broadcasts a move to everyone with the same board', async () => {
    const { a, b, w } = await table();
    const forB = b.nextState((s) => s.board!.moves === 1);
    const forW = w.nextState((s) => s.board!.moves === 1);
    const before = Date.now();
    a.send({ t: 'move', move: { cell: 4 } });
    const [sb, sw] = await Promise.all([forB, forW]);
    expect(sb.board).toEqual(sw.board);
    expect(sb.board!.cells[4]).toBe(0);
    expect(sb.board!.turn).toBe(1);
    expect(sb.board!.lastMoveAt).toBeGreaterThanOrEqual(before - 50);
    expect(sb.seats).toEqual([a.playerId, b.playerId]);
    // Mover gets it too.
    expect((await a.nextState((s) => s.board!.moves === 2).catch(() => null)) === null).toBe(true); // nothing extra
    expect(a.messages.some((m) => m.t === 'state' && m.state.board!.moves === 1)).toBe(true);
  });

  it('rejects illegal moves with the right reason and leaves the board alone', async () => {
    const { code, a, b, w } = await table();
    a.send({ t: 'move', move: { cell: 0 } });
    await b.nextState((s) => s.board!.moves === 1);
    const base = await snapshot(code);

    const cases: [Client, unknown, string][] = [
      [a, { cell: 1 }, 'not-your-turn'],
      [b, { cell: 0 }, 'occupied'],
      [w, { cell: 1 }, 'not-seated'],
      [b, { cell: 9 }, 'bad-move'],
      [b, { cell: -1 }, 'bad-move'],
      [b, { cell: 1.5 }, 'bad-move'],
      [b, { cell: '4' }, 'bad-move'],
      [b, { cell: null }, 'bad-move'],
      [b, null, 'bad-move'],
      [b, 'x', 'bad-move'],
    ];
    for (const [who, move, reason] of cases) {
      const p = who.next(isRejected(reason));
      who.send({ t: 'move', move });
      expect(await p, `${JSON.stringify(move)} -> ${reason}`).toEqual({ t: 'rejected', reason });
    }
    // Missing move field entirely.
    const p = b.next(isRejected('bad-move'));
    b.send({ t: 'move' });
    await p;

    const after = await snapshot(code);
    expect(after.board).toEqual(base.board);
    expect(after.seats).toEqual(base.seats);
    // No state broadcast reached the others for rejected moves.
    const extra = [a, w].flatMap((c) => c.messages.filter((m) => m.t === 'state' && m.state.board!.moves > 1));
    expect(extra).toHaveLength(0);
  });

  it('ignores client-supplied playerId / at / seq', async () => {
    const { code, a, b } = await table();
    const forged = Date.now() - 10 * 3600_000;
    const p = b.nextState((s) => s.board!.moves === 1);
    a.send({ t: 'move', move: { cell: 2, playerId: b.playerId, at: forged, seq: 99, mark: 1 }, playerId: b.playerId, at: forged, seq: 99 });
    const s = await p;
    expect(s.board!.cells[2]).toBe(0); // a's seat, not b's
    expect(s.board!.lastMoveAt).not.toBe(forged);
    expect(Math.abs((s.board!.lastMoveAt ?? 0) - Date.now())).toBeLessThan(5000);
    expect((await snapshot(code)).board!.turn).toBe(1);
  });

  it('advances moves and lastMoveAt monotonically', async () => {
    const { a, b } = await table();
    a.send({ t: 'move', move: { cell: 0 } });
    const s1 = await b.nextState((s) => s.board!.moves === 1);
    await wait(20);
    b.send({ t: 'move', move: { cell: 1 } });
    const s2 = await a.nextState((s) => s.board!.moves === 2);
    expect(s2.board!.lastMoveAt!).toBeGreaterThan(s1.board!.lastMoveAt!);
    expect(s2.board!.turn).toBe(0);
  });

  it('ends the game on a winning line, then rejects moves; reset starts round 2', async () => {
    const { code, a, b, w } = await table();
    const seq: [Client, number][] = [[a, 0], [b, 3], [a, 1], [b, 4], [a, 2]];
    for (const [who, cell] of seq) {
      who.send({ t: 'move', move: { cell } });
      await w.nextState((s) => s.board!.cells[cell] !== null);
    }
    const end = await snapshot(code);
    expect(end.board!.outcome).toEqual({ kind: 'win', seat: 0, line: [0, 1, 2] });
    expect(end.board!.moves).toBe(5);

    const p = b.next(isRejected('game-over'));
    b.send({ t: 'move', move: { cell: 8 } });
    await p;
    expect((await snapshot(code)).board).toEqual(end.board);

    // Watcher cannot reset.
    const pw = w.next(isRejected('not-seated'));
    w.send({ t: 'reset' });
    await pw;
    expect((await snapshot(code)).board!.round).toBe(1);

    // Seated player can.
    const next = w.nextState((s) => s.board!.round === 2);
    b.send({ t: 'reset' });
    const s = await next;
    expect(s.board).toMatchObject({ round: 2, outcome: null, moves: 0, lastMoveAt: null, turn: 0 });
    expect(s.board!.cells.every((c) => c === null)).toBe(true);
    expect(s.seats).toEqual([a.playerId, b.playerId]);
  });

  it('reaches a draw', async () => {
    const { code, a, b, w } = await table();
    const order = [0, 1, 2, 4, 3, 5, 7, 6, 8];
    for (const [i, cell] of order.entries()) {
      (i % 2 === 0 ? a : b).send({ t: 'move', move: { cell } });
      await w.nextState((s) => s.board!.cells[cell] !== null);
    }
    expect((await snapshot(code)).board!.outcome).toEqual({ kind: 'draw' });
  });

  it('handles seats: third sitter has no free seat; stand frees it', async () => {
    const { a, w } = await table();
    const p = w.next(isRejected('no-free-seat'));
    w.send({ t: 'sit' });
    await p;
    const free = w.nextState((s) => s.seats[0] === null);
    a.send({ t: 'stand' });
    await free;
    const pa = a.next(isRejected('not-seated'));
    a.send({ t: 'stand' });
    await pa;
    const taken = a.nextState((s) => s.seats[0] === w.playerId);
    w.send({ t: 'sit' });
    await taken;
  });
});

describe('reconnect', () => {
  it('restores identity, seat and board from the token; marks online flag', async () => {
    const { code, a, b, w } = await table();
    a.send({ t: 'move', move: { cell: 4 } });
    await b.nextState((s) => s.board!.moves === 1);
    expect(a.token).not.toBe('');

    const offline = w.nextState((s) => s.players.find((p) => p.id === a.playerId)?.online === false);
    await a.close();
    const s = await offline;
    expect(s.players.find((p) => p.id === b.playerId)?.online).toBe(true);

    const online = w.nextState((x) => x.players.find((p) => p.id === a.playerId)?.online === true);
    const a2 = await join(code, 'Ann', a.token);
    await online;
    expect(a2.playerId).toBe(a.playerId);
    const welcome = a2.messages.find((m) => m.t === 'welcome');
    if (welcome?.t !== 'welcome') throw new Error('no welcome');
    expect(welcome.state.seats).toEqual([a.playerId, b.playerId]);
    expect(welcome.state).toEqual(await snapshotNoSnapPlayer(code, welcome.state));
    expect(welcome.state.board!.cells[4]).toBe(0);
    expect(welcome.state.players).toHaveLength(3);

    // Still plays from its seat.
    b.send({ t: 'move', move: { cell: 0 } });
    await a2.nextState((x) => x.board!.moves === 2);
    a2.send({ t: 'move', move: { cell: 8 } });
    await w.nextState((x) => x.board!.moves === 3);
  });

  it('unknown token makes a new player', async () => {
    const code = await createRoom(tw.origin);
    const a = await join(code, 'A');
    const b = await join(code, 'B', 'not-a-real-token');
    expect(b.playerId).not.toBe(a.playerId);
    expect(b.token).not.toBe('not-a-real-token');
    expect(b.token.length).toBeGreaterThan(20);
  });

  it('a repeated hello on the same socket renames without a new token or player', async () => {
    const code = await createRoom(tw.origin);
    const a = await join(code, 'Old');
    const p = a.next((m) => m.t === 'welcome');
    a.send({ t: 'hello', name: 'New' });
    const m = await p;
    if (m.t !== 'welcome') throw new Error('unreachable');
    expect(m.you).toEqual({ id: a.playerId, name: 'New' });
    expect(m.token).toBe('');
    expect(m.state.players).toHaveLength(1);
  });
});

// The welcome state was captured before the snapshot watcher joined, so compare ignoring that watcher.
async function snapshotNoSnapPlayer(code: string, welcome: PublicState): Promise<PublicState> {
  const s = await snapshot(code);
  return { ...s, now: welcome.now, players: s.players.filter((p) => p.name !== 'snap').map((p) => ({ ...p, online: welcome.players.find((q) => q.id === p.id)?.online ?? p.online })) };
}

describe('persistence across worker restarts', () => {
  it('keeps the room, seats and board after dispose + start on the same persist dir', async () => {
    const { code, a, b } = await table();
    a.send({ t: 'move', move: { cell: 4 } });
    await b.nextState((s) => s.board!.moves === 1);
    const before = await snapshot(code);
    const token = b.token;
    await Promise.all(open.splice(0).map((c) => c.close().catch(() => {})));

    await tw.stop();
    tw = await startTestWorker(persist);

    expect((await fetch(`${tw.origin}/api/rooms/${code}`)).status).toBe(200);
    const b2 = await join(code, 'Bob', token);
    expect(b2.playerId).toBe(b.playerId);
    const welcome = b2.messages.find((m) => m.t === 'welcome');
    if (welcome?.t !== 'welcome') throw new Error('no welcome');
    expect(welcome.state.board).toEqual(before.board);
    expect(welcome.state.seats).toEqual(before.seats);
    b2.send({ t: 'move', move: { cell: 0 } });
    await b2.nextState((s) => s.board!.moves === 2);
  });
});
