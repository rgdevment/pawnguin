import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { squareName } from '../src/shared/games/knight-tour';
import type { GameId, PublicState } from '../src/shared/protocol';
import { Client, createRoom, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';
import { knightTour, squareSolution } from './solvers';

// Rows written for one finished attempt: its start, the flushes of its moves, its end and its stored verdict.
const ATTEMPT_ROW_BUDGET = 6;
const PACE_MS = 215;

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
});
