import { normalizeCode, type RoomMode } from '../shared/protocol';
import { randomCode } from './random';
import { handleRankingApi } from './ranking-api';

export { Room } from './room';
export { Accounts } from './accounts/accounts';
export { Leaderboard } from './records/leaderboard';

const CREATE_ATTEMPTS = 8;

// Set only in local runs (`--var DEBUG_REVIEWS:1`) so tests can read each attempt's verdict and its source.
interface DebugEnv {
  DEBUG_REVIEWS?: string;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const ranking = await handleRankingApi(request, env);
    if (ranking) return ranking;

    const client = request.headers.get('cf-connecting-ip') ?? 'local';

    if (url.pathname === '/api/rooms') {
      if (request.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
      if (!(await env.CREATE_LIMITER.limit({ key: client })).success) return json({ error: 'rate-limited' }, 429);
      return createRoom(env, await requestedMode(request));
    }

    const match = /^\/api\/rooms\/([^/]+)(\/ws|\/reviews|\/writes)?$/.exec(url.pathname);
    if (match?.[1]) {
      const debug = match[2] === '/reviews' || match[2] === '/writes';
      if (debug && env.DEBUG_REVIEWS !== '1') return json({ error: 'not-found' }, 404);
      if (!(await env.LOOKUP_LIMITER.limit({ key: client })).success) return json({ error: 'rate-limited' }, 429);
      const code = normalizeCode(safeDecode(match[1]));
      if (!code) return json({ error: 'bad-code' }, 400);
      const room = env.ROOMS.getByName(code);
      if (match[2] === '/ws') {
        if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected-websocket' }, 426);
        return room.fetch(request);
      }
      if (debug) {
        if (request.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
        return json(match[2] === '/reviews' ? await room.reviews() : { rowsWritten: await room.writes() });
      }
      if (request.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
      return (await room.exists()) ? json({ code }) : json({ error: 'not-found' }, 404);
    }

    return json({ error: 'not-found' }, 404);
  },
} satisfies ExportedHandler<Env & DebugEnv>;

async function createRoom(env: Env, mode: RoomMode): Promise<Response> {
  for (let i = 0; i < CREATE_ATTEMPTS; i++) {
    const code = randomCode();
    if (await env.ROOMS.getByName(code).create(code, mode)) return json({ code, mode }, 201);
  }
  return json({ error: 'no-free-code' }, 503);
}

async function requestedMode(request: Request): Promise<RoomMode> {
  const body = (await request.json().catch(() => null)) as { mode?: unknown } | null;
  return body?.mode === 'solo' ? 'solo' : 'room';
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return '';
  }
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
