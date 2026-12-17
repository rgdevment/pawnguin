import { expect } from 'vitest';
import { KNIGHT_TOUR_ID, parseKnightSeed } from '../src/shared/games/knight-tour';
import { MAGIC_SQUARE_ID, parseSquareSeed } from '../src/shared/games/magic-square';
import { applyTrialMove, newTrialBoard, trialEnd, trialScore, type TrialBoard } from '../src/shared/games/trials';

const KNIGHT_SEED = /^(?:[5-8]:)?[a-h][1-8]$/;
const SQUARE_SEED = /^[3-8](?::\d+=\d+(?:,\d+=\d+)*)?$/;
const KNIGHT_SQUARE = /^[a-h][1-8]$/;
const MAX_MOVES = 400;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);

/** Throws (vitest assertion) unless `body` is a valid contract-v1 request whose replay with the shared rules agrees with it. */
export function assertContractRequest(body: unknown): void {
  expect(isRecord(body), 'body is an object').toBe(true);
  const req = body as Record<string, unknown>;
  const gameId = req['gameId'];
  expect([KNIGHT_TOUR_ID, MAGIC_SQUARE_ID], 'gameId').toContain(gameId);

  expect(Object.keys(req).sort()).toEqual(['attemptId', 'gameId', 'mode', 'moves', 'playerId', 'result', 'roomId', 'seed', 'startedAt', 'version']);
  expect(req['version']).toBe(1);
  expect(['room', 'solo']).toContain(req['mode']);
  for (const key of ['roomId', 'playerId', 'attemptId', 'seed'] as const) {
    expect(typeof req[key], key).toBe('string');
    expect((req[key] as string).length, key).toBeGreaterThan(0);
  }
  const startedAt = req['startedAt'];
  expect(isInt(startedAt) && startedAt > 0, 'startedAt is a positive integer').toBe(true);

  const seed = req['seed'] as string;
  let game: TrialBoard | null;
  if (gameId === KNIGHT_TOUR_ID) {
    expect(seed).toMatch(KNIGHT_SEED);
    expect(parseKnightSeed(seed), 'knight seed parses').not.toBeNull();
  } else {
    expect(seed).toMatch(SQUARE_SEED);
    expect(parseSquareSeed(seed), 'square seed parses').not.toBeNull();
  }
  game = newTrialBoard(gameId as 'knight-tour' | 'magic-square', seed);
  expect(game, 'seed builds a board').not.toBeNull();
  let board = game as TrialBoard;

  expect(Array.isArray(req['moves'])).toBe(true);
  const moves = req['moves'] as unknown[];
  expect(moves.length).toBeLessThanOrEqual(MAX_MOVES);

  let previous = startedAt as number;
  for (const [i, entry] of moves.entries()) {
    expect(isRecord(entry), `move ${i} is an object`).toBe(true);
    const m = entry as Record<string, unknown>;
    expect(Object.keys(m).every((k) => k === 'move' || k === 'serverTime' || k === 'clientTime'), `move ${i} keys`).toBe(true);
    expect('move' in m && 'serverTime' in m, `move ${i} has move and serverTime`).toBe(true);
    const serverTime = m['serverTime'];
    expect(isInt(serverTime), `move ${i} serverTime int`).toBe(true);
    expect(serverTime as number, `move ${i} serverTime >= previous`).toBeGreaterThanOrEqual(previous);
    previous = serverTime as number;
    if ('clientTime' in m) expect(isInt(m['clientTime']) && (m['clientTime'] as number) > 0, `move ${i} clientTime`).toBe(true);

    const shape = m['move'];
    expect(isRecord(shape), `move ${i} payload is an object`).toBe(true);
    if (gameId === KNIGHT_TOUR_ID) {
      expect(Object.keys(shape as object)).toEqual(['to']);
      expect((shape as { to: unknown }).to).toMatch(KNIGHT_SQUARE);
    } else {
      expect(Object.keys(shape as object).sort()).toEqual(['cell', 'value']);
      const { cell, value } = shape as { cell: unknown; value: unknown };
      expect(isInt(cell), `move ${i} cell`).toBe(true);
      expect(value === null || isInt(value), `move ${i} value`).toBe(true);
    }

    expect(trialEnd(board), `move ${i} comes after the attempt ended`).toBeNull();
    const verdict = applyTrialMove(board, shape);
    expect(verdict.ok, `move ${i} ${JSON.stringify(shape)} is legal`).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.move, `move ${i} is canonical`).toEqual(shape);
    board = verdict.board;
  }

  const result = req['result'];
  expect(isRecord(result), 'result is an object').toBe(true);
  const r = result as Record<string, unknown>;
  expect(Object.keys(r).every((k) => k === 'won' || k === 'timeMs' || k === 'score')).toBe(true);
  expect(typeof r['won']).toBe('boolean');
  expect(isInt(r['timeMs']) && (r['timeMs'] as number) >= 0, 'timeMs is a non-negative integer').toBe(true);
  const last = moves.at(-1) as { serverTime: number } | undefined;
  expect(r['timeMs'], 'timeMs = last move - startedAt (0 without moves)').toBe(last ? last.serverTime - (startedAt as number) : 0);
  expect(r['won'], 'won matches the replay').toBe(trialEnd(board) === 'won');

  const score = trialScore(board);
  if (gameId === KNIGHT_TOUR_ID) {
    expect(r['score'], 'score = squares visited, start included').toBe(score);
    expect(r['score']).toBe(moves.length + 1);
  } else {
    expect('score' in r, 'no score for the magic square').toBe(false);
  }
}
