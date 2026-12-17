import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatSquareSeed } from '../src/shared/games/magic-square';
import { replayTrial } from '../src/shared/games/trials';
import { assertContractRequest } from './contract';
import { wait } from './helpers';
import { lastState, overwrites, pick, play, quit, Rig, squareBoard, startAttempt } from './rig';
import { squareSolution } from './solvers';

let rig: Rig;

beforeAll(async () => {
  rig = await new Rig().start();
});

afterAll(async () => {
  await rig?.stop();
});

async function squareAttempt() {
  const code = await rig.create();
  const a = await rig.join(code, 'Ann');
  await pick(a, 'magic-square');
  const started = await startAttempt(a);
  return { code, a, board: squareBoard(started) };
}

describe('every accepted move reaches the anticheat, in order', () => {
  it('40 accepted moves then quit', async () => {
    const { code, a, board } = await squareAttempt();
    const moves = overwrites(board.fixed, 40);
    await play(a, moves, 150);
    await a.sync();
    await quit(a);
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.moves.map((m) => m.move)).toEqual(moves);
    expect(req!.result.won).toBe(false);
  }, 40_000);

  it('survives a socket close and a reconnect with the token', async () => {
    const { code, a, board } = await squareAttempt();
    const moves = overwrites(board.fixed, 11);
    await play(a, moves.slice(0, 5));
    await a.close();
    const b = await rig.join(code, 'Ann', a.token);
    expect(b.playerId).toBe(a.playerId);
    expect(squareBoard(lastState(b)).cells.filter((v) => v !== null).length).toBeGreaterThan(board.fixed.length);
    await play(b, moves.slice(5));
    await b.sync();
    await quit(b);
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.moves.map((m) => m.move)).toEqual(moves);
  }, 30_000);

  it('two sockets of one player alternating moves', async () => {
    const { code, a, board } = await squareAttempt();
    const b = await rig.join(code, 'Ann', a.token);
    const moves = overwrites(board.fixed, 14);
    for (const [i, move] of moves.entries()) {
      (i % 2 === 0 ? a : b).send({ t: 'move', move });
      await wait(120);
    }
    await a.sync();
    await b.sync();
    await quit(a);
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.moves.map((m) => m.move)).toEqual(moves);
  }, 30_000);

  it('rejected moves never appear and do not break the order', async () => {
    const { code, a, board } = await squareAttempt();
    const fixed = board.fixed[0]!;
    const moves = overwrites(board.fixed, 9);
    const rejected = [{ cell: fixed, value: 4 }, { cell: 99, value: 1 }, 'x', { cell: fixed, value: null }];
    for (const [i, move] of moves.entries()) {
      a.send({ t: 'move', move: rejected[i % rejected.length] });
      await wait(120);
      a.send({ t: 'move', move });
      await wait(120);
    }
    await a.sync();
    await quit(a);
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.moves.map((m) => m.move)).toEqual(moves);
    expect(a.messages.filter((m) => m.t === 'rejected')).toHaveLength(9);
  }, 30_000);
});

describe('worker restart mid-attempt', () => {
  it('5 unflushed moves are lost, and the attempt continues to a contract-valid win', async () => {
    const code = await rig.create();
    const a = await rig.join(code, 'Ann');
    await pick(a, 'magic-square');
    const started = squareBoard(await startAttempt(a));
    await play(a, overwrites(started.fixed, 5));
    await a.sync();
    expect(squareBoard(lastState(a)).cells).not.toEqual(started.cells);
    const token = a.token;

    await rig.restartRoom();
    const b = await rig.join(code, 'Ann', token);
    const mine = squareBoard(lastState(b));
    expect(mine.cells).toEqual(started.cells);

    const solution = squareSolution(started.cells, started.fixed);
    const free = solution.map((_, i) => i).filter((i) => !started.fixed.includes(i));
    const won = b.nextState((s) => s.trial?.attempts[0]?.status === 'won');
    await play(b, free.map((cell) => ({ cell, value: solution[cell] })));
    await won;
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.result.won).toBe(true);
    expect(req!.moves).toHaveLength(free.length);
  }, 40_000);

  it('33 moves come back as exactly 32', async () => {
    const code = await rig.create();
    const a = await rig.join(code, 'Ann');
    await pick(a, 'magic-square');
    const started = squareBoard(await startAttempt(a));
    const moves = overwrites(started.fixed, 33);
    await play(a, moves, 150);
    await a.sync();
    const token = a.token;

    await rig.restartRoom();
    const b = await rig.join(code, 'Ann', token);
    const seed = formatSquareSeed({ size: started.size, fixed: started.cells });
    const codes = moves.slice(0, 32).map((m) => `${m.cell}=${m.value}`);
    const expected = replayTrial('magic-square', seed, codes);
    expect(squareBoard(lastState(b)).cells).toEqual(expected && 'cells' in expected ? expected.cells : null);

    await quit(b);
    const [req] = await rig.requestsFor(code, 1);
    assertContractRequest(req);
    expect(req!.moves.map((m) => m.move)).toEqual(moves.slice(0, 32));
  }, 40_000);
});

describe('storage rows', () => {
  it('rejected moves do not raise the write counter', async () => {
    const { code, a, board } = await squareAttempt();
    await a.sync();
    const before = await rig.writes(code);
    const fixed = board.fixed[0]!;
    for (let i = 0; i < 15; i++) a.send({ t: 'move', move: { cell: fixed, value: 1 } });
    await a.sync();
    expect(a.messages.filter((m) => m.t === 'rejected')).toHaveLength(15);
    expect((await rig.writes(code)) - before).toBe(0);
  });

  it('the same name on a reconnect writes nothing, a new name writes one row', async () => {
    const code = await rig.create();
    const a = await rig.join(code, 'Ann');
    await a.sync();
    const before = await rig.writes(code);
    await a.close();
    const b = await rig.join(code, 'Ann', a.token);
    await b.sync();
    expect((await rig.writes(code)) - before).toBe(0);
    const c = await rig.join(code, 'Ann', a.token);
    await c.sync();
    expect((await rig.writes(code)) - before).toBe(0);
    const d = await rig.join(code, 'Anna', a.token);
    await d.sync();
    expect((await rig.writes(code)) - before).toBe(1);
  });

  it('a reconnect of a player who was not away deletes no away key', async () => {
    const code = await rig.create();
    const a = await rig.join(code, 'Ann');
    a.send({ t: 'sit' });
    await a.sync();
    const before = await rig.writes(code);
    const second = await rig.join(code, 'Ann', a.token);
    await second.sync();
    expect((await rig.writes(code)) - before).toBe(0);
    await second.close();
    await a.sync();
    expect((await rig.writes(code)) - before).toBe(0);
  });
});

describe('socket attachment size', () => {
  it('the fullest pending buffer stays far below 16384 bytes', () => {
    const entry = ['63=64', 1_700_000_000_000, 1_700_000_000_000];
    const tag = { playerId: 'abcdefghijkm', pending: { round: 999_999, entries: Array.from({ length: 31 }, () => entry), rejected: 999_999 } };
    const size = new TextEncoder().encode(JSON.stringify(tag)).byteLength;
    console.info(`worst case attachment: ${size} bytes of 16384`);
    expect(size).toBeLessThan(2048);
  });
});

