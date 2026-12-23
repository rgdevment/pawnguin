import { createServer } from 'node:net';
import { join } from 'node:path';
import { unstable_startWorker as startWorker } from 'wrangler';
import type { TestWorker } from './helpers';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
  });
}

export const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
export const ADMIN = 'test-owner';
export const ACCOUNT_SECRET = 'test-account-secret';
export const HUMAN_SIGNALS = { webdriver: false, trustedClick: true };

const limiter = (id: string, limit = 1_000_000) => ({ type: 'ratelimit', namespace_id: id, simple: { limit, period: 60 } }) as const;

export async function startRankingWorker(persist: string, options: { registry?: string; debugReviews?: boolean; limit?: number } = {}): Promise<TestWorker> {
  const port = await freePort();
  const inspectorPort = await freePort();
  const worker = await startWorker({
    config: 'wrangler.jsonc',
    build: { command: '' } as never,
    bindings: {
      SEAT_GRACE_MS: { type: 'plain_text', value: '300' },
      CREATE_LIMITER: limiter('1001'),
      LOOKUP_LIMITER: limiter('1002', options.limit),
      ACCOUNT_LIMITER: limiter('1003', options.limit),
      ACCOUNT_SECRET: { type: 'plain_text', value: ACCOUNT_SECRET },
      TURNSTILE_SITE_KEY: { type: 'plain_text', value: '1x00000000000000000000AA' },
      TURNSTILE_SECRET: { type: 'plain_text', value: '1x0000000000000000000000000000000AA' },
      ADMIN_TOKEN: { type: 'plain_text', value: ADMIN },
      DEBUG_RECORDS: { type: 'plain_text', value: '1' },
      ...(options.debugReviews ? { DEBUG_REVIEWS: { type: 'plain_text' as const, value: '1' } } : {}),
    },
    dev: {
      server: { hostname: '127.0.0.1', port },
      inspector: { port: inspectorPort },
      persist,
      registry: options.registry ?? join(persist, 'registry'),
      logLevel: process.env.TEST_WORKER_LOGS ? 'debug' : 'error',
    } as never,
  });
  await worker.ready;
  const origin = (await worker.url).origin;
  return { worker, origin, persist, stop: () => worker.dispose() };
}

export interface Api {
  origin: string;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<Response>;
  get(path: string, headers?: Record<string, string>): Promise<Response>;
  newAccount(handle: string, marks?: unknown[]): Promise<{ handle: string; cookie: string; code: string; res: Response; rows: number }>;
  ticket(cookie: string, game: string, signals?: unknown): Promise<string>;
  finish(attempt: Partial<Attempt> & { ticket: string | null }): Promise<{ rows: number; res: Response }>;
  ranking(board: string): Promise<{ handle: string; rank: number; won: boolean; score: number | null; timeMs: number }[]>;
  mine(board: string, cookie: string): Promise<{ personal: Record<string, unknown> | null; public: Record<string, unknown> | null; inReview: boolean }>;
  reviews(): Promise<{ boards: { board: string; items: ReviewItem[] }[] }>;
  decide(board: string, handle: string, target: 'public' | 'pending', approve: boolean, attemptId?: string): Promise<{ rows: number; res: Response }>;
  report(board: string, cookie: string, handle: string): Promise<{ rows: number; res: Response }>;
  reportByMany(board: string, handle: string, count: number): Promise<{ handle: string; cookie: string; rows: number; hidden: boolean }[]>;
  login(handle: string, code: string): Promise<{ rows: number; res: Response; cookie: string }>;
  startCodeChange(cookie: string, code: string): Promise<{ rows: number; res: Response; recoveryCode: string; proof: string }>;
  confirmCodeChange(cookie: string, proof: string): Promise<{ rows: number; res: Response; cookie: string }>;
}

interface ReviewItem {
  handle: string;
  public: { attemptId: string } | null;
  pending: { attemptId: string } | null;
}

export interface Attempt {
  result: { won: boolean; timeMs: number; score?: number };
  verdict: 'ok' | 'suspect' | 'reject';
  source: 'service' | 'fallback' | 'none';
  mode: 'solo' | 'room';
  attemptId: string;
  playerId: string;
  gameId: string;
  seed: string;
  startedAt: number;
  ticket: string | null;
}

export const rows = (res: Response): number => Number(res.headers.get('x-rows-written') ?? NaN);
export const cookieOf = (res: Response): string => (res.headers.get('set-cookie') ?? '').split(';')[0]!;

let counter = 0;
export const uniqueId = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`.slice(0, 20);

export function apiFor(origin: string): Api {
  const withOrigin = (headers: Record<string, string> = {}) => ({ Origin: origin, 'content-type': 'application/json', ...headers });
  const admin = { Authorization: `Bearer ${ADMIN}` };
  const api: Api = {
    origin,
    post: (path, body, headers) => fetch(origin + path, { method: 'POST', headers: withOrigin(headers), body: JSON.stringify(body) }),
    get: (path, headers) => fetch(origin + path, headers ? { headers } : {}),
    async newAccount(handle, marks) {
      const res = await api.post('/api/accounts', { handle, turnstile: DUMMY_TOKEN, ...(marks ? { marks } : {}) });
      const body = (await res.clone().json()) as { recoveryCode?: string };
      const cookie = cookieOf(res);
      return { handle, cookie, code: body.recoveryCode ?? '', res, rows: rows(res) };
    },
    async ticket(cookie, game, signals = HUMAN_SIGNALS) {
      const res = await api.post('/api/ranked/ticket', { game, turnstile: DUMMY_TOKEN, signals }, { Cookie: cookie });
      if (res.status !== 200) throw new Error(`ticket failed: ${res.status}`);
      return ((await res.json()) as { ticket: string }).ticket;
    },
    async finish(attempt) {
      const game = attempt.gameId ?? 'knight-tour';
      const full: Attempt = {
        result: { won: true, timeMs: 60_000 },
        verdict: 'ok',
        source: 'service',
        mode: 'solo',
        attemptId: uniqueId('att'),
        playerId: 'p1',
        gameId: game,
        seed: game === 'magic-square' ? '3' : 'e4',
        startedAt: Date.now(),
        ...attempt,
      };
      const res = await api.post('/api/debug/attempt-finished', full);
      return { rows: rows(res), res };
    },
    async ranking(board) {
      return ((await (await api.get(`/api/records/${board}`)).json()) as { entries: Awaited<ReturnType<Api['ranking']>> }).entries;
    },
    async mine(board, cookie) {
      return (await api.get(`/api/records/${board}/me`, { Cookie: cookie })).json() as ReturnType<Api['mine']>;
    },
    async reviews() {
      return (await api.get('/api/admin/reviews', admin)).json() as ReturnType<Api['reviews']>;
    },
    async decide(board, handle, target, approve, attemptId) {
      const queued = (await api.reviews()).boards.find((b) => b.board === board)?.items.find((i) => i.handle === handle);
      const body = { board, handle, target, approve, attemptId: attemptId ?? queued?.[target]?.attemptId };
      const res = await api.post('/api/admin/reviews', body, admin);
      return { rows: rows(res), res };
    },
    async report(board, cookie, handle) {
      const res = await api.post(`/api/records/${board}/report`, { handle }, { Cookie: cookie });
      return { rows: rows(res), res };
    },
    async reportByMany(board, handle, count) {
      const reports = [];
      for (let i = 0; i < count; i++) {
        const reporter = await api.newAccount(uniqueId('q'));
        const report = await api.report(board, reporter.cookie, handle);
        const { hidden } = (await report.res.json()) as { hidden: boolean };
        reports.push({ handle: reporter.handle, cookie: reporter.cookie, rows: report.rows, hidden });
      }
      return reports;
    },
    async login(handle, code) {
      const res = await api.post('/api/accounts/login', { handle, code });
      return { rows: rows(res), res, cookie: cookieOf(res) };
    },
    async startCodeChange(cookie, code) {
      const res = await api.post('/api/accounts/code', { code }, cookie ? { Cookie: cookie } : {});
      const body = (await res.clone().json()) as { recoveryCode?: string; proof?: string };
      return { rows: rows(res), res, recoveryCode: body.recoveryCode ?? '', proof: body.proof ?? '' };
    },
    async confirmCodeChange(cookie, proof) {
      const res = await api.post('/api/accounts/code/confirm', { proof }, cookie ? { Cookie: cookie } : {});
      return { rows: rows(res), res, cookie: cookieOf(res) };
    },
  };
  return api;
}
