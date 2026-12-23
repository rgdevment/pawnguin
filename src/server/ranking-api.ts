import { emailSignIn } from './accounts/email';
import { issueCodeChange, readCodeChange } from './accounts/code-change';
import { clearedSessionCookie, readSession, sessionCookie, sessionHandle, sessionKey } from './accounts/session';
import { normalizeHandle, normalizeRecoveryCode, recoveryCode, sha256Hex } from './accounts/tokens';
import type { RankingEnv } from './ranking-env';
import { RANKED_BOARDS, isBoardKey, isRankedGame, markFrom, type BoardKey } from '../shared/boards';
import type { FinishedAttempt } from './attempts/finished';
import { recordAttempt } from './records/hook';
import type { StoredMark } from './records/leaderboard';
import { issueTicket } from './records/ticket';
import { isAutomated, parseSignals } from './security/signals';
import { verifyTurnstile } from './security/turnstile';

const MAX_BODY_BYTES = 8192;
const MAX_CLAIMED_MARKS = 20;
const RANKING_MAX_AGE_S = 15;

type Handler = (request: Request, env: RankingEnv, params: string[]) => Promise<Response>;

interface Route {
  method: 'GET' | 'POST';
  pattern: RegExp;
  handler: Handler;
  limited?: boolean;
}

const routes: Route[] = [
  { method: 'GET', pattern: /^\/api\/accounts\/me$/, handler: me },
  { method: 'GET', pattern: /^\/api\/accounts\/me\/records$/, handler: allMyRecords, limited: true },
  { method: 'POST', pattern: /^\/api\/accounts$/, handler: createAccount, limited: true },
  { method: 'POST', pattern: /^\/api\/accounts\/login$/, handler: login, limited: true },
  { method: 'POST', pattern: /^\/api\/accounts\/code$/, handler: startCodeChange, limited: true },
  { method: 'POST', pattern: /^\/api\/accounts\/code\/confirm$/, handler: confirmCodeChange, limited: true },
  { method: 'POST', pattern: /^\/api\/accounts\/logout$/, handler: logout },
  { method: 'POST', pattern: /^\/api\/accounts\/email$/, handler: emailNotAvailable },
  { method: 'GET', pattern: /^\/api\/ranked\/config$/, handler: rankedConfig },
  { method: 'POST', pattern: /^\/api\/ranked\/ticket$/, handler: rankedTicket, limited: true },
  { method: 'GET', pattern: /^\/api\/records\/([a-z0-9-]+)$/, handler: ranking },
  { method: 'GET', pattern: /^\/api\/records\/([a-z0-9-]+)\/me$/, handler: myRecords },
  { method: 'POST', pattern: /^\/api\/records\/([a-z0-9-]+)\/report$/, handler: report, limited: true },
  { method: 'GET', pattern: /^\/api\/admin\/reviews$/, handler: listReviews },
  { method: 'POST', pattern: /^\/api\/admin\/reviews$/, handler: decideReview },
  { method: 'POST', pattern: /^\/api\/debug\/attempt-finished$/, handler: debugAttemptFinished },
];

export async function handleRankingApi(request: Request, env: RankingEnv): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  const matches = routes.filter((r) => r.pattern.test(pathname));
  if (matches.length === 0) return null;
  const route = matches.find((r) => r.method === request.method);
  if (!route) return json({ error: 'method-not-allowed' }, 405);
  if (route.method === 'POST' && !isAdminRoute(pathname) && !sameOrigin(request)) return json({ error: 'bad-origin' }, 403);
  const client = request.headers.get('cf-connecting-ip') ?? 'local';
  const { success } = route.limited
    ? await env.ACCOUNT_LIMITER.limit({ key: `${route.pattern.source}:${client}` })
    : await env.LOOKUP_LIMITER.limit({ key: `ranking:${client}` });
  if (!success) return json({ error: 'rate-limited' }, 429);
  try {
    return await route.handler(request, env, route.pattern.exec(pathname)!.slice(1));
  } catch (error) {
    if (!(error instanceof SessionUnavailable)) throw error;
    console.error('session check failed', error.cause);
    return json({ error: 'unavailable' }, 503);
  }
}

class SessionUnavailable extends Error {}

function accounts(env: RankingEnv) {
  return env.ACCOUNTS.getByName('accounts');
}

// A failed check is an error, never an open session nor a signed-out answer.
async function isSessionOpen(env: RankingEnv, handle: string, key: string): Promise<boolean> {
  try {
    return await accounts(env).isSessionOpen(handle, key);
  } catch (cause) {
    throw new SessionUnavailable('session check failed', { cause });
  }
}

function signedInHandle(request: Request, env: RankingEnv): Promise<string | null> {
  return sessionHandle(request, env.ACCOUNT_SECRET, (handle, key) => isSessionOpen(env, handle, key));
}

function isAdminRoute(pathname: string): boolean {
  return pathname.startsWith('/api/admin/') || pathname.startsWith('/api/debug/');
}

function sameOrigin(request: Request): boolean {
  return request.headers.get('Origin') === new URL(request.url).origin;
}

// Keeps the cookie of a closed session: confirming a change of code again after a lost answer needs it.
async function me(request: Request, env: RankingEnv): Promise<Response> {
  const session = await readSession(request, env.ACCOUNT_SECRET);
  if (!session) return json({ handle: null });
  const open = await isSessionOpen(env, session.handle, session.key);
  return json(open ? { handle: session.handle } : { handle: null, closed: true });
}

async function createAccount(request: Request, env: RankingEnv): Promise<Response> {
  if (!env.ACCOUNT_SECRET || !env.TURNSTILE_SECRET) return json({ error: 'not-configured' }, 503);
  const body = await readBody(request);
  const handle = normalizeHandle(body?.['handle']);
  if (!handle) return json({ error: 'bad-handle' }, 400);
  if (!(await verifyTurnstile(env.TURNSTILE_SECRET, body?.['turnstile'], clientIp(request), 'account'))) {
    return json({ error: 'turnstile-failed' }, 403);
  }
  const code = recoveryCode();
  const codeHash = await sha256Hex(code);
  const created = await accounts(env).create(handle, codeHash);
  if (!created.value) return json({ error: 'handle-taken' }, 409);
  const claimed = await claimLocalMarks(env, handle, body?.['marks']);
  return json(
    { handle, recoveryCode: code, claimed: claimed.boards },
    201,
    { 'Set-Cookie': await sessionCookie(request, env.ACCOUNT_SECRET, handle, codeHash) },
    created.written + claimed.written,
    env,
  );
}

async function claimLocalMarks(env: RankingEnv, handle: string, input: unknown): Promise<{ boards: BoardKey[]; written: number }> {
  if (!Array.isArray(input)) return { boards: [], written: 0 };
  const byBoard = new Map<BoardKey, StoredMark[]>();
  for (const item of input.slice(0, MAX_CLAIMED_MARKS) as unknown[]) {
    if (typeof item !== 'object' || item === null) continue;
    const { board, won, score, timeMs, at } = item as Record<string, unknown>;
    const mark = markFrom({ won: won === true, timeMs: timeMs as number, ...(typeof score === 'number' ? { score } : {}) });
    if (!isBoardKey(board) || !mark) continue;
    const when = Number.isSafeInteger(at) && (at as number) > 0 && (at as number) <= Date.now() ? (at as number) : Date.now();
    byBoard.set(board, [...(byBoard.get(board) ?? []), { ...mark, at: when, attemptId: null }]);
  }
  let written = 0;
  const boards: BoardKey[] = [];
  for (const [board, marks] of byBoard) {
    const result = await env.LEADERBOARDS.getByName(board).claim(handle, marks);
    written += result.written;
    if (result.value) boards.push(board);
  }
  return { boards, written };
}

// Writes nothing and leaves the code as it is, so every device that signs in with it stays signed in.
async function login(request: Request, env: RankingEnv): Promise<Response> {
  if (!env.ACCOUNT_SECRET) return json({ error: 'not-configured' }, 503);
  const body = await readBody(request);
  const handle = normalizeHandle(body?.['handle']);
  const codeHash = await hashOfCode(body?.['code']);
  if (!handle || !codeHash || !(await accounts(env).matches(handle, codeHash))) return json({ error: 'bad-credentials' }, 401);
  const cookie = await sessionCookie(request, env.ACCOUNT_SECRET, handle, codeHash);
  return json({ handle }, 200, { 'Set-Cookie': cookie }, 0, env);
}

// Changes nothing yet: the current code stays valid until the player confirms having saved the next one.
async function startCodeChange(request: Request, env: RankingEnv): Promise<Response> {
  if (!env.ACCOUNT_SECRET) return json({ error: 'not-configured' }, 503);
  const handle = await signedInHandle(request, env);
  if (!handle) return json({ error: 'no-account' }, 401);
  const currentHash = await hashOfCode((await readBody(request))?.['code']);
  if (!currentHash || !(await accounts(env).matches(handle, currentHash))) return json({ error: 'bad-code' }, 401);
  const nextCode = recoveryCode();
  const proof = await issueCodeChange(env.ACCOUNT_SECRET, handle, currentHash, await sha256Hex(nextCode));
  return json({ recoveryCode: nextCode, proof }, 200, {}, 0, env);
}

async function confirmCodeChange(request: Request, env: RankingEnv): Promise<Response> {
  if (!env.ACCOUNT_SECRET) return json({ error: 'not-configured' }, 503);
  const change = await readCodeChange(env.ACCOUNT_SECRET, (await readBody(request))?.['proof']);
  if (!change) return json({ error: 'bad-proof' }, 400);
  const { handle, currentHash, nextHash } = change;
  // After a lost answer the device still holds the cookie of the replaced code, so the proof decides instead of the stored code.
  const sessionKeys = await Promise.all([currentHash, nextHash].map(sessionKey));
  const signedIn = await sessionHandle(request, env.ACCOUNT_SECRET, async (owner, key) => owner === handle && sessionKeys.includes(key));
  if (!signedIn) return json({ error: 'no-account' }, 401);
  if (change.expired) return json({ error: 'code-change-expired' }, 410);
  const changed = await accounts(env).changeCode(handle, currentHash, nextHash);
  if (!changed.value) return json({ error: 'code-changed' }, 409);
  const cookie = await sessionCookie(request, env.ACCOUNT_SECRET, handle, nextHash);
  return json({ handle }, 200, { 'Set-Cookie': cookie }, changed.written, env);
}

async function hashOfCode(input: unknown): Promise<string | null> {
  const code = normalizeRecoveryCode(input);
  return code && sha256Hex(code);
}

async function logout(request: Request): Promise<Response> {
  return json({ handle: null }, 200, { 'Set-Cookie': clearedSessionCookie(request) });
}

async function emailNotAvailable(): Promise<Response> {
  if (!emailSignIn) return json({ error: 'email-not-available' }, 501);
  return json({ error: 'not-implemented' }, 501);
}

async function rankedConfig(_request: Request, env: RankingEnv): Promise<Response> {
  const ready = Boolean(env.ACCOUNT_SECRET && env.TURNSTILE_SECRET && env.TURNSTILE_SITE_KEY);
  return json({ siteKey: ready ? env.TURNSTILE_SITE_KEY : null, boards: RANKED_BOARDS });
}

async function rankedTicket(request: Request, env: RankingEnv): Promise<Response> {
  if (!env.ACCOUNT_SECRET || !env.TURNSTILE_SECRET) return json({ error: 'not-configured' }, 503);
  const handle = await signedInHandle(request, env);
  if (!handle) return json({ error: 'no-account' }, 401);
  const body = await readBody(request);
  const game = body?.['game'];
  if (!isRankedGame(game)) return json({ error: 'bad-game' }, 400);
  if (!(await verifyTurnstile(env.TURNSTILE_SECRET, body?.['turnstile'], clientIp(request), 'ranked'))) {
    return json({ error: 'turnstile-failed' }, 403);
  }
  const automated = isAutomated(parseSignals(body?.['signals']));
  return json({ ticket: await issueTicket(env.ACCOUNT_SECRET, handle, game, automated) });
}

async function ranking(_request: Request, env: RankingEnv, [board]: string[]): Promise<Response> {
  if (!isBoardKey(board)) return json({ error: 'not-found' }, 404);
  const entries = await env.LEADERBOARDS.getByName(board).ranking();
  return json({ board, entries }, 200, { 'Cache-Control': `public, max-age=${RANKING_MAX_AGE_S}` });
}

async function myRecords(request: Request, env: RankingEnv, [board]: string[]): Promise<Response> {
  if (!isBoardKey(board)) return json({ error: 'not-found' }, 404);
  const handle = await signedInHandle(request, env);
  if (!handle) return json({ error: 'no-account' }, 401);
  return json(await env.LEADERBOARDS.getByName(board).mine(handle));
}

async function allMyRecords(request: Request, env: RankingEnv): Promise<Response> {
  const handle = await signedInHandle(request, env);
  if (!handle) return json({ error: 'no-account' }, 401);
  const boards = await Promise.all(RANKED_BOARDS.map(async (board) => ({ board, ...(await env.LEADERBOARDS.getByName(board).mine(handle)) })));
  return json({ handle, boards });
}

async function report(request: Request, env: RankingEnv, [board]: string[]): Promise<Response> {
  if (!isBoardKey(board)) return json({ error: 'not-found' }, 404);
  const reporter = await signedInHandle(request, env);
  if (!reporter) return json({ error: 'no-account' }, 401);
  const handle = normalizeHandle((await readBody(request))?.['handle']);
  if (!handle) return json({ error: 'bad-handle' }, 400);
  const result = await env.LEADERBOARDS.getByName(board).report(handle, reporter);
  return json({ hidden: result.value }, 200, {}, result.written, env);
}

async function listReviews(request: Request, env: RankingEnv): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'not-found' }, 404);
  const boards = await Promise.all(
    RANKED_BOARDS.map(async (board) => ({ board, items: await env.LEADERBOARDS.getByName(board).reviews() })),
  );
  return json({ boards: boards.filter((b) => b.items.length > 0) });
}

async function decideReview(request: Request, env: RankingEnv): Promise<Response> {
  if (!(await isOwner(request, env))) return json({ error: 'not-found' }, 404);
  const body = await readBody(request);
  const board = body?.['board'];
  const handle = normalizeHandle(body?.['handle']);
  const target = body?.['target'];
  const attemptId = body?.['attemptId'];
  const approve = body?.['approve'];
  if (!isBoardKey(board) || !handle || (target !== 'public' && target !== 'pending') || typeof attemptId !== 'string' || typeof approve !== 'boolean') {
    return json({ error: 'bad-request' }, 400);
  }
  const result = await env.LEADERBOARDS.getByName(board).review(handle, target, attemptId, approve);
  return json({ changed: result.value }, result.value ? 200 : 409, {}, result.written, env);
}

async function isOwner(request: Request, env: RankingEnv): Promise<boolean> {
  const given = /^Bearer (.+)$/.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!env.ADMIN_TOKEN || !given) return false;
  return (await sha256Hex(given)) === (await sha256Hex(env.ADMIN_TOKEN));
}

async function debugAttemptFinished(request: Request, env: RankingEnv): Promise<Response> {
  if (env.DEBUG_RECORDS !== '1') return json({ error: 'not-found' }, 404);
  const written = await recordAttempt(env, (await readBody(request)) as unknown as FinishedAttempt);
  return json({ written }, 200, {}, written, env);
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text().catch(() => '');
  if (text.length === 0 || text.length > MAX_BODY_BYTES) return null;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function clientIp(request: Request): string | null {
  return request.headers.get('cf-connecting-ip');
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}, written?: number, env?: RankingEnv): Response {
  const debug = written !== undefined && env?.DEBUG_RECORDS === '1' ? { 'X-Rows-Written': String(written) } : {};
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers, ...debug } });
}
