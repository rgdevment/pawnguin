import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePersistDir, removeDir, type TestWorker } from './helpers';
import { apiFor, startRankingWorker, type Api } from './ranking-helpers';

const LIMIT = 4;
const BOARDS = ['knight-tour-5', 'knight-tour-6', 'knight-tour-8', 'magic-square-3', 'magic-square-4'];

let tw: TestWorker;
let api: Api;
let dir: string;

beforeAll(async () => {
  dir = makePersistDir();
  tw = await startRankingWorker(dir, { limit: LIMIT });
  api = apiFor(tw.origin);
});

afterAll(async () => {
  await tw?.stop();
  removeDir(dir);
});

// Two full windows plus one, so a window that turns over in the middle cannot hide a missing limit.
async function burst(send: () => Promise<Response>): Promise<number[]> {
  const statuses: number[] = [];
  for (let i = 0; i < LIMIT * 2 + 1; i++) statuses.push((await send()).status);
  return statuses;
}

describe('guesses are limited per IP', () => {
  it('owner key guesses', async () => {
    const statuses = await burst(() => api.get('/api/admin/reviews', { Authorization: 'Bearer wrong' }));
    expect(statuses[0]).toBe(404);
    expect(statuses).toContain(429);
  });

  it('reports, counted together across boards', async () => {
    let i = 0;
    const statuses = await burst(() => api.post(`/api/records/${BOARDS[i++ % BOARDS.length]}/report`, { handle: 'someone' }));
    expect(statuses[0]).toBe(401);
    expect(statuses).toContain(429);
  });

  it('sign-in guesses', async () => {
    const statuses = await burst(() => api.post('/api/accounts/login', { handle: 'someone', code: 'AAAA-AAAA-AAAA-AAAA-AAAA' }));
    expect(statuses[0]).toBe(401);
    expect(statuses).toContain(429);
  });

  it('current code guesses when changing it', async () => {
    const statuses = await burst(() => api.post('/api/accounts/code', { code: 'AAAA-AAAA-AAAA-AAAA-AAAA' }));
    expect(statuses[0]).toBe(401);
    expect(statuses).toContain(429);
  });

  it('code change confirmations', async () => {
    const statuses = await burst(() => api.post('/api/accounts/code/confirm', { proof: 'nope' }));
    expect(statuses[0]).toBe(400);
    expect(statuses).toContain(429);
  });
});
