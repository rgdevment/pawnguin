import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertContractRequest } from './contract';
import { Client, rawSocket, wait } from './helpers';
import { lastState, pick, play, quit, Rig, squareBoard, startAttempt } from './rig';
import { squareSolution } from './solvers';

let rig: Rig;

beforeAll(async () => {
  rig = await new Rig().start();
});

afterAll(async () => {
  await rig?.stop();
});

async function expectReject(c: Client, msg: unknown, reason: string): Promise<void> {
  const p = c.next((m) => m.t === 'rejected');
  c.send(msg);
  expect(await p).toEqual({ t: 'rejected', reason });
}

describe('creating a solo room', () => {
  it('reads the mode from the POST body and defaults to room', async () => {
    const solo = await rig.create('solo');
    expect((await fetch(`${rig.room.origin}/api/rooms/${solo}`)).status).toBe(200);
    expect(lastState(await rig.join(solo, 'Ann')).mode).toBe('solo');

    const plain = await rig.create();
    expect(lastState(await rig.join(plain, 'Ann')).mode).toBe('room');

    for (const body of ['{"mode":"duo"}', 'not json', '{"mode":5}', '[]']) {
      const res = await fetch(`${rig.room.origin}/api/rooms`, { method: 'POST', body });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { mode: string }).mode).toBe('room');
    }
  });

  it('takes one player, defaults to the knight tour and refuses three in a row', async () => {
    const code = await rig.create('solo');
    const a = await rig.join(code, 'Ann');
    const s = lastState(a);
    expect(s).toMatchObject({ mode: 'solo', game: 'knight-tour', host: a.playerId, board: null });
    expect(s.trial).toMatchObject({ game: 'knight-tour', attempts: [], mine: null });

    const second = await rawSocket(rig.room.origin, `/api/rooms/${code}/ws`, JSON.stringify({ t: 'hello', name: 'Bob' }));
    expect(second.texts.map((t) => JSON.parse(t))).toEqual([{ t: 'error', reason: 'room-full' }]);
    expect(second.closeCode).toBe(4403);

    const again = await rig.join(code, 'Ann', a.token);
    expect(again.playerId).toBe(a.playerId);

    await expectReject(a, { t: 'pick', game: 'three-in-a-row' }, 'bad-move');
    expect((await pick(a, 'magic-square')).game).toBe('magic-square');
    expect((await pick(a, 'knight-tour')).game).toBe('knight-tour');
  });
});

describe('repeated attempts', () => {
  it('each start after an ended attempt opens a new round with its own seed', async () => {
    const code = await rig.create('solo');
    const a = await rig.join(code, 'Ann');
    const rounds: number[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await startAttempt(a);
      rounds.push(s.trial!.round);
      if (i === 0) await expectReject(a, { t: 'start' }, 'game-in-progress');
      await quit(a);
      if (i === 0) await expectReject(a, { t: 'start' }, 'too-soon');
      await wait(3100);
    }
    expect(rounds[1]).toBeGreaterThan(rounds[0]!);
    expect(rounds[2]).toBeGreaterThan(rounds[1]!);

    const reqs = await rig.requestsFor(code, 3);
    for (const r of reqs) {
      assertContractRequest(r);
      expect(r.mode).toBe('solo');
    }
    expect(reqs[1]!.seed).not.toBe(reqs[0]!.seed);
    expect(reqs[2]!.seed).not.toBe(reqs[1]!.seed);
    expect(new Set(reqs.map((r) => r.attemptId)).size).toBe(3);
  }, 40_000);

  it('picking the game again does not skip the pause between solo attempts', async () => {
    const code = await rig.create('solo');
    const a = await rig.join(code, 'Ann');
    await startAttempt(a);
    await quit(a);
    await pick(a, 'magic-square');
    await expectReject(a, { t: 'start' }, 'too-soon');
    await wait(3100);
    await startAttempt(a);
  }, 20_000);

  it('a room keeps mode room and a second start stays already-played', async () => {
    const code = await rig.create();
    const a = await rig.join(code, 'Ann');
    await pick(a, 'knight-tour');
    await startAttempt(a);
    await quit(a);
    await expectReject(a, { t: 'start' }, 'already-played');
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.mode).toBe('room');
  });

  it('wins a magic square alone and can start again', async () => {
    const code = await rig.create('solo');
    const a = await rig.join(code, 'Ann');
    await pick(a, 'magic-square');
    const board = squareBoard(await startAttempt(a));
    const solution = squareSolution(board.cells, board.fixed);
    const free = solution.map((_, i) => i).filter((i) => !board.fixed.includes(i));
    const won = a.nextState((s) => s.trial?.attempts[0]?.status === 'won');
    await play(a, free.map((cell) => ({ cell, value: solution[cell] })));
    await won;
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req).toMatchObject({ mode: 'solo', result: { won: true } });
    await wait(3100);
    const next = await startAttempt(a);
    expect(next.trial!.attempts).toHaveLength(1);
    expect(next.trial!.round).toBeGreaterThan(1);
  }, 30_000);
});

describe('start ticket', () => {
  it('accepts up to 512 characters, refuses the rest and never shows it', async () => {
    const code = await rig.create('solo');
    const a = await rig.join(code, 'Ann');
    const ticket = 'T'.repeat(512);

    for (const bad of ['T'.repeat(513), 5, '', null, ['x']]) {
      const err = a.next((m) => m.t === 'error');
      a.send({ t: 'start', ticket: bad });
      expect(await err).toEqual({ t: 'error', reason: 'bad-message' });
    }
    await a.sync();
    expect(lastState(a).trial!.attempts).toEqual([]);

    const started = a.nextState((s) => s.trial?.mine != null);
    a.send({ t: 'start', ticket });
    expect((await started).trial!.attempts).toHaveLength(1);
    await quit(a);
    await rig.requestsFor(code, 1);
    await a.sync();
    expect(JSON.stringify(a.messages)).not.toContain(ticket);
    expect(JSON.stringify(a.messages)).not.toContain('"ticket"');
  });
});
