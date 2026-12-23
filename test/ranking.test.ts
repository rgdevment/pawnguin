import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CODE_CHANGE_TTL_MS, issueCodeChange } from '../src/server/accounts/code-change';
import { sessionKey } from '../src/server/accounts/session';
import { sha256Hex, sign } from '../src/server/accounts/tokens';
import { makePersistDir, removeDir, type TestWorker } from './helpers';
import { ACCOUNT_SECRET, ADMIN, HUMAN_SIGNALS, apiFor, startRankingWorker, uniqueId, type Api } from './ranking-helpers';

let tw: TestWorker;
let api: Api;
let dir: string;

beforeAll(async () => {
  dir = makePersistDir();
  tw = await startRankingWorker(dir);
  api = apiFor(tw.origin);
});

afterAll(async () => {
  await tw?.stop();
  removeDir(dir);
});

const KNIGHT = 'knight-tour-8';
const MAGIC = 'magic-square-3';
// No other block publishes here, so a mark never falls out of the top 10 for unrelated reasons.
const QUIET = 'magic-square-4';
const CHOSEN_CODE = 'AAAA-BBBB-CCCC-DDDD-EEEE';

async function player(game = 'knight-tour') {
  const acct = await api.newAccount(uniqueId('p'));
  const ticket = await api.ticket(acct.cookie, game);
  return { ...acct, ticket };
}

const inRanking = async (board: string, handle: string) => (await api.ranking(board)).some((e) => e.handle === handle);
const inReviews = async (board: string, handle: string) =>
  (await api.reviews()).boards.some((b) => b.board === board && b.items.some((i) => i.handle === handle));

async function publish(author: { cookie: string }, timeMs: number, verdict: 'ok' | 'suspect' = 'ok') {
  const attemptId = uniqueId('a');
  const ticket = await api.ticket(author.cookie, 'magic-square');
  await api.finish({ ticket, attemptId, verdict, gameId: 'magic-square', seed: '4', result: { won: true, timeMs } });
  return attemptId;
}

async function published(timeMs: number) {
  const author = await api.newAccount(uniqueId('p'));
  return { ...author, attemptId: await publish(author, timeMs) };
}

async function report(reporter: { cookie: string }, handle: string) {
  const { res, rows } = await api.report(QUIET, reporter.cookie, handle);
  return { rows, hidden: ((await res.json()) as { hidden: boolean }).hidden };
}

const signedInAs = async (cookie: string) => ((await (await api.get('/api/accounts/me', { Cookie: cookie })).json()) as { handle: string | null }).handle;

async function me(cookie: string) {
  const res = await api.get('/api/accounts/me', { Cookie: cookie });
  return { body: await res.json(), setCookie: res.headers.get('set-cookie') };
}

describe('accounts', () => {
  it('create returns the recovery code once and sets an HttpOnly SameSite=Lax cookie', async () => {
    const handle = uniqueId('a');
    const { res, code, cookie } = await api.newAccount(handle);
    expect(res.status).toBe(201);
    expect(code).toMatch(/^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('pg_account=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(cookie.startsWith('pg_account=')).toBe(true);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const me = await api.get('/api/accounts/me', { Cookie: cookie });
    const meText = await me.text();
    expect(JSON.parse(meText)).toEqual({ handle });
    expect(meText).not.toContain(code);
  });

  it('/api/accounts/me answers null without a cookie or with a forged one', async () => {
    expect(await (await api.get('/api/accounts/me')).json()).toEqual({ handle: null });
    expect(await (await api.get('/api/accounts/me', { Cookie: 'pg_account=alice.1.AAAA' })).json()).toEqual({ handle: null });
  });

  it('normalizes the handle to lowercase', async () => {
    const handle = uniqueId('m');
    const { res } = await api.newAccount(handle.toUpperCase());
    expect(((await res.json()) as { handle: string }).handle).toBe(handle);
  });

  it('a duplicate handle is 409', async () => {
    const handle = uniqueId('d');
    expect((await api.newAccount(handle)).res.status).toBe(201);
    const second = await api.newAccount(handle.toUpperCase());
    expect(second.res.status).toBe(409);
    expect(second.res.headers.get('set-cookie')).toBeNull();
  });

  it('a bad handle is 400', async () => {
    expect((await api.post('/api/accounts', { handle: 'a!', turnstile: 'XXXX.DUMMY.TOKEN.XXXX' })).status).toBe(400);
  });

  it('a bad turnstile token is 403 and creates nothing', async () => {
    const handle = uniqueId('t');
    const res = await api.post('/api/accounts', { handle, turnstile: 'nope' });
    expect(res.status).toBe(403);
    expect((await api.newAccount(handle)).res.status).toBe(201);
  });

  it('a missing or foreign Origin is 403', async () => {
    const body = JSON.stringify({ handle: uniqueId('o'), turnstile: 'XXXX.DUMMY.TOKEN.XXXX' });
    expect((await fetch(`${tw.origin}/api/accounts`, { method: 'POST', body })).status).toBe(403);
    expect((await fetch(`${tw.origin}/api/accounts`, { method: 'POST', body, headers: { Origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('signing in answers only the handle and a session, taking the code however it is typed', async () => {
    const { handle, code } = await api.newAccount(uniqueId('r'));
    const ok = await api.login(handle, code.toLowerCase().replaceAll('-', ''));
    expect(ok.res.status).toBe(200);
    expect(ok.rows).toBe(0);
    expect(await ok.res.json()).toEqual({ handle });
    expect(ok.res.headers.get('set-cookie')).toContain('HttpOnly');
    expect(await signedInAs(ok.cookie)).toBe(handle);
    expect((await api.login(handle.toUpperCase(), code.replaceAll('-', ' '))).res.status).toBe(200);
  });

  it('a wrong handle or code does not sign in', async () => {
    const { handle, code } = await api.newAccount(uniqueId('r'));
    const other = await api.newAccount(uniqueId('r'));
    for (const [who, secret] of [
      [handle, 'AAAA-AAAA-AAAA-AAAA-AAAA'],
      [uniqueId('x'), code],
      [handle, other.code],
      [handle, 'short'],
      [handle, ''],
      ['a!', code],
    ] as const) {
      const { res } = await api.login(who, secret);
      expect(res.status, `${who} ${secret}`).toBe(401);
      expect(await res.json()).toEqual({ error: 'bad-credentials' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('two devices stay signed in with the same code, and leaving one keeps the other', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const second = await api.login(account.handle, account.code);
    expect(await signedInAs(account.cookie)).toBe(account.handle);
    expect(await signedInAs(second.cookie)).toBe(account.handle);
    const left = await api.post('/api/accounts/logout', {}, { Cookie: second.cookie });
    expect(left.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(await signedInAs(account.cookie)).toBe(account.handle);
    expect((await api.get('/api/accounts/me/records', { Cookie: account.cookie })).status).toBe(200);
    expect((await api.login(account.handle, account.code)).res.status).toBe(200);
  });

  it('the old recovery routes do not exist', async () => {
    const { handle, code, cookie } = await api.newAccount(uniqueId('r'));
    const unknown = await api.post('/api/accounts/no-such-route', {}, { Cookie: cookie });
    expect(unknown.ok).toBe(false);
    for (const path of ['/api/accounts/recover', '/api/accounts/recover/confirm']) {
      const res = await api.post(path, { handle, code }, { Cookie: cookie });
      expect(res.status, path).toBe(unknown.status);
      expect(res.headers.get('set-cookie'), path).toBeNull();
    }
  });

  it('logout clears the cookie', async () => {
    const { cookie } = await api.newAccount(uniqueId('l'));
    const res = await api.post('/api/accounts/logout', {}, { Cookie: cookie });
    expect(res.status).toBe(200);
    const cleared = res.headers.get('set-cookie') ?? '';
    expect(cleared).toContain('pg_account=;');
    expect(cleared).toContain('Max-Age=0');
    const after = (cleared.split(';')[0] ?? '').trim();
    expect(await (await api.get('/api/accounts/me', { Cookie: after })).json()).toEqual({ handle: null });
  });

  it('email sign-in is 501', async () => {
    expect((await api.post('/api/accounts/email', { email: 'a@b.co' })).status).toBe(501);
  });

  it('claiming local marks lands in the personal record and never in the public ranking', async () => {
    const handle = uniqueId('c');
    const { cookie, res } = await api.newAccount(handle, [
      { board: KNIGHT, won: true, timeMs: 9000, at: Date.now() - 1000 },
      { board: KNIGHT, won: true, timeMs: 7000, at: Date.now() - 500 },
      { board: MAGIC, won: true, timeMs: 4000 },
      { board: 'bogus', won: true, timeMs: 1 },
      { board: KNIGHT, won: false, timeMs: 1 },
    ]);
    expect(((await res.json()) as { claimed: string[] }).claimed.sort()).toEqual([KNIGHT, MAGIC]);
    const knight = await api.mine(KNIGHT, cookie);
    expect(knight.personal).toMatchObject({ won: true, timeMs: 7000, attemptId: null });
    expect(knight.public).toBeNull();
    expect((await api.mine(MAGIC, cookie)).personal).toMatchObject({ timeMs: 4000 });
    expect(await inRanking(KNIGHT, handle)).toBe(false);
    expect(await inRanking(MAGIC, handle)).toBe(false);
  });

  it('/api/records/:board/me needs an account and a known board', async () => {
    expect((await api.get(`/api/records/${KNIGHT}/me`)).status).toBe(401);
    const { cookie } = await api.newAccount(uniqueId('n'));
    expect((await api.get('/api/records/chess-9/me', { Cookie: cookie })).status).toBe(404);
    expect((await api.get('/api/records/chess-9')).status).toBe(404);
  });
});

describe('changing the code in two steps', () => {
  const works = async (handle: string, code: string) => (await api.login(handle, code)).res.status;
  const offer = (account: { cookie: string; code: string }) => api.startCodeChange(account.cookie, account.code);

  async function expectRefused(res: Response, status: number, error: string) {
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
    expect(res.headers.get('set-cookie')).toBeNull();
  }

  async function expectUntouched(account: { handle: string; cookie: string; code: string }) {
    expect(await signedInAs(account.cookie)).toBe(account.handle);
    expect(await works(account.handle, account.code)).toBe(200);
  }

  it('the first step changes nothing: the old code and cookie keep working, the new code does not', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const first = await api.startCodeChange(account.cookie, account.code.toLowerCase().replaceAll('-', ''));
    expect(first.res.status).toBe(200);
    expect(first.res.headers.get('set-cookie')).toBeNull();
    expect(first.rows).toBe(0);
    expect(await first.res.json()).toEqual({ recoveryCode: first.recoveryCode, proof: first.proof });
    expect(first.recoveryCode).toMatch(/^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);
    expect(first.recoveryCode).not.toBe(account.code);
    await expectUntouched(account);
    expect(await works(account.handle, first.recoveryCode)).toBe(401);
  });

  it('asking needs a session and the current code of that account', async () => {
    const a = await api.newAccount(uniqueId('r'));
    const b = await api.newAccount(uniqueId('r'));
    await expectRefused((await api.startCodeChange('', a.code)).res, 401, 'no-account');
    await expectRefused((await api.startCodeChange('pg_account=alice.1.AAAA', a.code)).res, 401, 'no-account');
    for (const code of ['AAAA-AAAA-AAAA-AAAA-AAAA', 'short', '', b.code]) {
      await expectRefused((await api.startCodeChange(a.cookie, code)).res, 401, 'bad-code');
    }
    await expectRefused(await api.post('/api/accounts/code', {}, { Cookie: a.cookie }), 401, 'bad-code');
    await expectRefused(await api.post('/api/accounts/code', { handle: b.handle, code: b.code }, { Cookie: a.cookie }), 401, 'bad-code');
    await expectUntouched(a);
    await expectUntouched(b);
  });

  it('the session decides the account, not a handle in the body', async () => {
    const a = await api.newAccount(uniqueId('r'));
    const b = await api.newAccount(uniqueId('r'));
    const res = await api.post('/api/accounts/code', { handle: b.handle, code: a.code }, { Cookie: a.cookie });
    const { proof, recoveryCode } = (await res.json()) as { proof: string; recoveryCode: string };
    expect(await (await api.confirmCodeChange(a.cookie, proof)).res.json()).toEqual({ handle: a.handle });
    expect(await works(a.handle, recoveryCode)).toBe(200);
    await expectUntouched(b);
  });

  it('a lost first answer can be asked again with the old code', async () => {
    const account = await api.newAccount(uniqueId('r'));
    await offer(account);
    const again = await offer(account);
    expect(again.res.status).toBe(200);
    expect((await api.confirmCodeChange(account.cookie, again.proof)).res.status).toBe(200);
    expect(await works(account.handle, again.recoveryCode)).toBe(200);
  });

  it('confirming writes once, keeps this device in and swaps the codes', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const other = await api.login(account.handle, account.code);
    const next = await offer(account);
    const done = await api.confirmCodeChange(account.cookie, next.proof);
    expect(done.res.status).toBe(200);
    expect(done.rows).toBe(1);
    expect(await done.res.json()).toEqual({ handle: account.handle });
    expect(done.cookie).not.toBe(account.cookie);
    for (let i = 0; i < 2; i++) expect(await me(other.cookie)).toEqual({ body: { handle: null, closed: true }, setCookie: null });
    expect((await me(done.cookie)).body).toEqual({ handle: account.handle });
    expect(await works(account.handle, account.code)).toBe(401);
    const back = await api.login(account.handle, next.recoveryCode);
    expect(back.res.status).toBe(200);
    expect((await me(back.cookie)).body).toEqual({ handle: account.handle });
  });

  it('a lost answer can be confirmed again with the old cookie, without writing', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const next = await offer(account);
    expect((await api.confirmCodeChange(account.cookie, next.proof)).res.status).toBe(200);
    expect((await me(account.cookie)).body).toEqual({ handle: null, closed: true });
    const again = await api.confirmCodeChange(account.cookie, next.proof);
    expect(again.res.status).toBe(200);
    expect(again.rows).toBe(0);
    expect(await signedInAs(again.cookie)).toBe(account.handle);
  });

  it('an expired cookie is signed out, not closed, even after the code changed', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const next = await offer(account);
    await api.confirmCodeChange(account.cookie, next.proof);
    const key = await sessionKey(await sha256Hex(account.code));
    const signedAt = async (time: number) => `pg_account=${await sign(ACCOUNT_SECRET, 'account-v2', [account.handle, String(time), key])}`;
    expect((await me(await signedAt(Date.now()))).body).toEqual({ handle: null, closed: true });
    expect(await me(await signedAt(Date.now() - 401 * 24 * 60 * 60 * 1000))).toEqual({ body: { handle: null }, setCookie: null });
  });

  it('a proof is no use without a session of its account', async () => {
    const a = await api.newAccount(uniqueId('r'));
    const b = await api.newAccount(uniqueId('r'));
    const next = await offer(a);
    for (const cookie of ['', b.cookie, 'pg_account=alice.1.AAAA']) {
      await expectRefused((await api.confirmCodeChange(cookie, next.proof)).res, 401, 'no-account');
    }
    await expectUntouched(a);
    await expectUntouched(b);
    expect(await works(a.handle, next.recoveryCode)).toBe(401);
  });

  it('two changes confirmed at once from two devices: one wins', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const second = await api.login(account.handle, account.code);
    const cookies = [account.cookie, second.cookie];
    const changes = [await offer(account), await api.startCodeChange(second.cookie, account.code)];
    const answers = await Promise.all(changes.map((c, i) => api.confirmCodeChange(cookies[i]!, c.proof)));
    expect(answers.map((a) => a.res.status).sort()).toEqual([200, 409]);
    const winner = answers.findIndex((a) => a.res.status === 200);
    const loser = 1 - winner;
    await expectRefused(answers[loser]!.res, 409, 'code-changed');
    expect(await signedInAs(cookies[loser]!)).toBeNull();
    expect(await signedInAs(answers[winner]!.cookie)).toBe(account.handle);
    expect(await works(account.handle, changes[loser]!.recoveryCode)).toBe(401);
    expect(await works(account.handle, changes[winner]!.recoveryCode)).toBe(200);
  });

  it('an old proof does not undo a later change of code', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const toB = await offer(account);
    const b = await api.confirmCodeChange(account.cookie, toB.proof);
    const toC = await api.startCodeChange(b.cookie, toB.recoveryCode);
    const c = await api.confirmCodeChange(b.cookie, toC.proof);
    expect(c.res.status).toBe(200);
    for (const cookie of [account.cookie, b.cookie]) {
      await expectRefused((await api.confirmCodeChange(cookie, toB.proof)).res, 409, 'code-changed');
    }
    // The cookie of a code the proof does not name is not a session for it.
    await expectRefused((await api.confirmCodeChange(c.cookie, toB.proof)).res, 401, 'no-account');
    expect(await signedInAs(c.cookie)).toBe(account.handle);
    expect(await works(account.handle, toB.recoveryCode)).toBe(401);
    expect(await works(account.handle, toC.recoveryCode)).toBe(200);
  });

  it('a recovery code sent by the client is ignored in both steps', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const res = await api.post('/api/accounts/code', { code: account.code, recoveryCode: CHOSEN_CODE }, { Cookie: account.cookie });
    const first = (await res.json()) as { recoveryCode: string; proof: string };
    expect(first.recoveryCode).not.toBe(CHOSEN_CODE);
    const done = await api.post('/api/accounts/code/confirm', { proof: first.proof, recoveryCode: CHOSEN_CODE }, { Cookie: account.cookie });
    expect(done.status).toBe(200);
    expect(await works(account.handle, CHOSEN_CODE)).toBe(401);
    expect(await works(account.handle, first.recoveryCode)).toBe(200);
  });

  it('a tampered or foreign proof is 400 and changes nothing', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const other = await api.newAccount(uniqueId('r'));
    const { proof } = await offer(account);
    const [handle, currentHash, nextHash, issuedAt, mac] = proof.split('.') as [string, string, string, string, string];
    const forged = [
      [handle, currentHash, await sha256Hex(CHOSEN_CODE), issuedAt, mac],
      [other.handle, currentHash, nextHash, issuedAt, mac],
      [handle, currentHash, nextHash, String(Number(issuedAt) + 1), mac],
      [handle, currentHash, nextHash, issuedAt, `${mac.startsWith('A') ? 'B' : 'A'}${mac.slice(1)}`],
    ].map((fields) => fields.join('.'));
    const session = account.cookie.slice('pg_account='.length);
    const ticket = await api.ticket(account.cookie, 'knight-tour');
    for (const bad of [...forged, session, ticket, 'nope', '']) {
      const { res } = await api.confirmCodeChange(account.cookie, bad);
      expect(res.status, bad).toBe(400);
      expect(await res.json()).toEqual({ error: 'bad-proof' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    await expectUntouched(account);
    await expectUntouched(other);
  });

  it('an expired proof is 410 and changes nothing', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const issued = Date.now() - CODE_CHANGE_TTL_MS - 1000;
    const proof = await issueCodeChange(ACCOUNT_SECRET, account.handle, await sha256Hex(account.code), await sha256Hex(CHOSEN_CODE), issued);
    await expectRefused((await api.confirmCodeChange(account.cookie, proof)).res, 410, 'code-change-expired');
    await expectUntouched(account);
    expect(await works(account.handle, CHOSEN_CODE)).toBe(401);
  });

  it('confirming closes every older cookie on all five account routes and opens the new one', async () => {
    const account = await api.newAccount(uniqueId('r'));
    const other = await api.login(account.handle, account.code);
    const next = await offer(account);
    const fresh = (await api.confirmCodeChange(account.cookie, next.proof)).cookie;
    const ticket = { game: 'knight-tour', turnstile: 'XXXX.DUMMY.TOKEN.XXXX', signals: HUMAN_SIGNALS };
    const routes: [string, (cookie: string) => Promise<Response>][] = [
      ['all records', (cookie) => api.get('/api/accounts/me/records', { Cookie: cookie })],
      ['board records', (cookie) => api.get(`/api/records/${KNIGHT}/me`, { Cookie: cookie })],
      ['ticket', (cookie) => api.post('/api/ranked/ticket', ticket, { Cookie: cookie })],
      ['report', (cookie) => api.post(`/api/records/${KNIGHT}/report`, { handle: 'nobody' }, { Cookie: cookie })],
    ];
    expect(await signedInAs(account.cookie)).toBeNull();
    expect(await signedInAs(other.cookie)).toBeNull();
    expect(await signedInAs(fresh)).toBe(account.handle);
    for (const [name, send] of routes) {
      for (const old of [account.cookie, other.cookie]) {
        const closed = await send(old);
        expect(closed.status, name).toBe(401);
        expect(await closed.json(), name).toEqual({ error: 'no-account' });
      }
      expect((await send(fresh)).status, name).toBe(200);
    }
  });
});

describe('ranked tickets', () => {
  it('need an account, a ranked game and a passing turnstile', async () => {
    const { cookie } = await api.newAccount(uniqueId('k'));
    const body = { game: 'knight-tour', turnstile: 'XXXX.DUMMY.TOKEN.XXXX', signals: HUMAN_SIGNALS };
    expect((await api.post('/api/ranked/ticket', body)).status).toBe(401);
    expect((await api.post('/api/ranked/ticket', { ...body, game: 'chess' }, { Cookie: cookie })).status).toBe(400);
    expect((await api.post('/api/ranked/ticket', { ...body, turnstile: 'bad' }, { Cookie: cookie })).status).toBe(403);
    expect((await api.post('/api/ranked/ticket', body, { Cookie: cookie })).status).toBe(200);
  });

  it('/api/ranked/config exposes the site key and the boards', async () => {
    const body = (await (await api.get('/api/ranked/config')).json()) as { siteKey: string; boards: string[] };
    expect(body.siteKey).toBe('1x00000000000000000000AA');
    expect(body.boards).toContain(KNIGHT);
  });
});

describe('ranking rules through the hook', () => {
  it('ok + service + solo with a valid ticket enters the public ranking', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, result: { won: true, timeMs: 12_345 } });
    const entry = (await api.ranking(KNIGHT)).find((e) => e.handle === p.handle);
    expect(entry).toMatchObject({ won: true, timeMs: 12_345 });
    const mine = await api.mine(KNIGHT, p.cookie);
    expect(mine.personal).toMatchObject({ timeMs: 12_345 });
    expect(mine.public).toMatchObject({ timeMs: 12_345, state: 'ok' });
  });

  it('orders the ranking by won, score and time', async () => {
    const [a, b, c] = [await player('magic-square'), await player('magic-square'), await player('magic-square')];
    await api.finish({ ticket: a.ticket, gameId: 'magic-square', result: { won: true, timeMs: 5000 } });
    await api.finish({ ticket: b.ticket, gameId: 'magic-square', result: { won: true, timeMs: 3000 } });
    await api.finish({ ticket: c.ticket, gameId: 'magic-square', result: { won: false, timeMs: 1000, score: 5 } });
    const order = (await api.ranking(MAGIC)).map((e) => e.handle).filter((h) => [a.handle, b.handle, c.handle].includes(h));
    expect(order).toEqual([b.handle, a.handle, c.handle]);
  });

  it('a worse later attempt does not replace the record', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, result: { won: true, timeMs: 10_000 } });
    const t2 = await api.ticket(p.cookie, 'knight-tour');
    await api.finish({ ticket: t2, result: { won: true, timeMs: 20_000 } });
    expect((await api.mine(KNIGHT, p.cookie)).public).toMatchObject({ timeMs: 10_000 });
  });

  it('a suspect attempt is hidden, shows up in reviews and is published on approval', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, verdict: 'suspect', result: { won: true, timeMs: 8000 } });
    expect(await inRanking(KNIGHT, p.handle)).toBe(false);
    expect(await inReviews(KNIGHT, p.handle)).toBe(true);
    const mine = await api.mine(KNIGHT, p.cookie);
    expect(mine.personal).toMatchObject({ timeMs: 8000 });
    expect(mine.public).toBeNull();
    expect(mine.inReview).toBe(true);
    const { res } = await api.decide(KNIGHT, p.handle, 'pending', true);
    expect(await res.json()).toEqual({ changed: true });
    expect((await api.ranking(KNIGHT)).find((e) => e.handle === p.handle)).toMatchObject({ timeMs: 8000 });
    expect(await inReviews(KNIGHT, p.handle)).toBe(false);
    expect((await api.mine(KNIGHT, p.cookie)).public).toMatchObject({ state: 'approved' });
  });

  it('rejecting a pending attempt discards it without publishing', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, verdict: 'suspect', result: { won: true, timeMs: 8000 } });
    await api.decide(KNIGHT, p.handle, 'pending', false);
    expect(await inRanking(KNIGHT, p.handle)).toBe(false);
    expect(await inReviews(KNIGHT, p.handle)).toBe(false);
  });

  it('a reject verdict never enters anything and writes 0 rows', async () => {
    const p = await player();
    const { rows } = await api.finish({ ticket: p.ticket, verdict: 'reject' });
    expect(rows).toBe(0);
    expect(await inRanking(KNIGHT, p.handle)).toBe(false);
    expect((await api.mine(KNIGHT, p.cookie)).personal).toBeNull();
  });

  it("source 'fallback' behaves like suspect, and so does 'none'", async () => {
    for (const source of ['fallback', 'none'] as const) {
      const p = await player();
      await api.finish({ ticket: p.ticket, source });
      expect(await inRanking(KNIGHT, p.handle), source).toBe(false);
      expect(await inReviews(KNIGHT, p.handle), source).toBe(true);
      expect((await api.mine(KNIGHT, p.cookie)).personal, source).not.toBeNull();
    }
  });

  it("mode 'room' updates only the personal record", async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, mode: 'room', result: { won: true, timeMs: 6000 } });
    const mine = await api.mine(KNIGHT, p.cookie);
    expect(mine.personal).toMatchObject({ timeMs: 6000 });
    expect(mine.public).toBeNull();
    expect(await inRanking(KNIGHT, p.handle)).toBe(false);
    expect(await inReviews(KNIGHT, p.handle)).toBe(false);
  });

  it('a ticket issued with webdriver signals voids the attempt', async () => {
    const acct = await api.newAccount(uniqueId('w'));
    for (const signals of [{ webdriver: true, trustedClick: true }, { webdriver: false, trustedClick: false }, null]) {
      const ticket = await api.ticket(acct.cookie, 'knight-tour', signals);
      const { rows } = await api.finish({ ticket });
      expect(rows).toBe(0);
    }
    expect(await inRanking(KNIGHT, acct.handle)).toBe(false);
    expect((await api.mine(KNIGHT, acct.cookie)).personal).toBeNull();
  });

  it('a start outside the 2-minute ticket window gives the personal record only', async () => {
    for (const startedAt of [Date.now() - 10 * 60_000, Date.now() + 10 * 60_000]) {
      const p = await player();
      await api.finish({ ticket: p.ticket, startedAt });
      const mine = await api.mine(KNIGHT, p.cookie);
      expect(mine.personal).not.toBeNull();
      expect(mine.public).toBeNull();
      expect(await inRanking(KNIGHT, p.handle)).toBe(false);
    }
  });

  it('a ticket for another game is ignored', async () => {
    const p = await player('magic-square');
    const { rows } = await api.finish({ ticket: p.ticket, gameId: 'knight-tour' });
    expect(rows).toBe(0);
    expect((await api.mine(KNIGHT, p.cookie)).personal).toBeNull();
  });

  it('a malformed ticket, no ticket, a bad seed or a bad result are ignored', async () => {
    const p = await player();
    expect((await api.finish({ ticket: null })).rows).toBe(0);
    expect((await api.finish({ ticket: `${p.ticket}x` })).rows).toBe(0);
    expect((await api.finish({ ticket: p.cookie.slice('pg_account='.length) })).rows).toBe(0);
    expect((await api.finish({ ticket: p.ticket, seed: 'zz' })).rows).toBe(0);
    expect((await api.finish({ ticket: p.ticket, result: { won: false, timeMs: 5 } })).rows).toBe(0);
    expect((await api.mine(KNIGHT, p.cookie)).personal).toBeNull();
  });

  it('a reused ticket on a second attempt stays out of the public ranking; replaying the same attempt is harmless', async () => {
    const p = await player();
    const first = await api.finish({ ticket: p.ticket, attemptId: uniqueId('f'), result: { won: true, timeMs: 30_000 } });
    expect(first.rows).toBe(1);
    const second = await api.finish({ ticket: p.ticket, attemptId: uniqueId('s'), result: { won: true, timeMs: 1000 } });
    expect(second.rows).toBe(1);
    const mine = await api.mine(KNIGHT, p.cookie);
    expect(mine.personal).toMatchObject({ timeMs: 1000 });
    expect(mine.public).toMatchObject({ timeMs: 30_000 });
    expect((await api.ranking(KNIGHT)).find((e) => e.handle === p.handle)?.timeMs).toBe(30_000);

    const replayId = uniqueId('r');
    const q = await player();
    await api.finish({ ticket: q.ticket, attemptId: replayId, result: { won: true, timeMs: 15_000 } });
    const replay = await api.finish({ ticket: q.ticket, attemptId: replayId, result: { won: true, timeMs: 15_000 } });
    expect(replay.rows).toBe(0);
    expect((await api.mine(KNIGHT, q.cookie)).public).toMatchObject({ timeMs: 15_000 });
  });

  it('a ticket reused on another knight-tour board stays out of that board public ranking but updates the personal record', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, attemptId: uniqueId('a'), seed: '5:a1', result: { won: true, timeMs: 30_000 } });
    await api.finish({ ticket: p.ticket, attemptId: uniqueId('b'), seed: 'e4', result: { won: true, timeMs: 1000 } });
    expect((await api.ranking('knight-tour-5')).some((e) => e.handle === p.handle)).toBe(true);
    expect((await api.ranking('knight-tour-8')).some((e) => e.handle === p.handle)).toBe(false);
    expect((await api.mine('knight-tour-8', p.cookie)).personal).not.toBeNull();
  });

  it('a better replay of the same attempt with the same ticket still ranks', async () => {
    const q = await player();
    const id = uniqueId('b');
    await api.finish({ ticket: q.ticket, attemptId: id, result: { won: true, timeMs: 15_000 } });
    await api.finish({ ticket: q.ticket, attemptId: id, result: { won: true, timeMs: 14_000 } });
    expect((await api.mine(KNIGHT, q.cookie)).public).toMatchObject({ timeMs: 14_000 });
  });
});

describe('reports and owner decisions', () => {
  it('reporting needs an account and a valid handle', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket });
    expect((await api.post(`/api/records/${KNIGHT}/report`, { handle: p.handle })).status).toBe(401);
    const { res } = await api.report(KNIGHT, p.cookie, 'a!');
    expect(res.status).toBe(400);
    expect(await inRanking(KNIGHT, p.handle)).toBe(true);
  });

  it('the third report hides the record, owner approval restores it and later reports no longer hide it', async () => {
    const author = await player();
    await api.finish({ ticket: author.ticket });
    expect(await inRanking(KNIGHT, author.handle)).toBe(true);

    const reports = await api.reportByMany(KNIGHT, author.handle, 3);
    expect(reports.map((r) => r.hidden)).toEqual([false, false, true]);
    expect(await inRanking(KNIGHT, author.handle)).toBe(false);
    expect(await inReviews(KNIGHT, author.handle)).toBe(true);
    expect((await api.mine(KNIGHT, author.cookie)).inReview).toBe(true);

    const repeat = await api.report(KNIGHT, reports[2]!.cookie, author.handle);
    expect(await repeat.res.json()).toEqual({ hidden: true });
    expect(repeat.rows).toBe(0);

    await api.decide(KNIGHT, author.handle, 'public', true);
    expect(await inRanking(KNIGHT, author.handle)).toBe(true);
    expect(await inReviews(KNIGHT, author.handle)).toBe(false);

    const later = await api.reportByMany(KNIGHT, author.handle, 3);
    expect(later.map((r) => [r.hidden, r.rows])).toEqual([[false, 0], [false, 0], [false, 0]]);
    expect(await inRanking(KNIGHT, author.handle)).toBe(true);
  });

  it('a better mark does not bring a reported player back before the owner decides', async () => {
    const author = await player();
    await api.finish({ ticket: author.ticket, result: { won: true, timeMs: 50_000 } });
    await api.reportByMany(KNIGHT, author.handle, 3);
    await api.finish({ ticket: await api.ticket(author.cookie, 'knight-tour'), result: { won: true, timeMs: 40_000 } });
    expect(await inRanking(KNIGHT, author.handle)).toBe(false);
    expect(await inReviews(KNIGHT, author.handle)).toBe(true);
    expect(await api.mine(KNIGHT, author.cookie)).toMatchObject({ public: { timeMs: 50_000, state: 'reported' }, personal: { timeMs: 40_000 }, inReview: true });

    await api.decide(KNIGHT, author.handle, 'pending', true);
    expect(await api.mine(KNIGHT, author.cookie)).toMatchObject({ public: { timeMs: 40_000, state: 'approved' }, inReview: false });
    expect(await inRanking(KNIGHT, author.handle)).toBe(true);
  });

  it('a decision on a mark that changed meanwhile does nothing', async () => {
    const author = await player();
    const seen = uniqueId('a');
    await api.finish({ ticket: author.ticket, verdict: 'suspect', attemptId: seen, result: { won: true, timeMs: 50_000 } });
    await api.finish({ ticket: await api.ticket(author.cookie, 'knight-tour'), verdict: 'suspect', result: { won: true, timeMs: 10 } });
    const { res, rows } = await api.decide(KNIGHT, author.handle, 'pending', true, seen);
    expect(res.status).toBe(409);
    expect(rows).toBe(0);
    expect(await inRanking(KNIGHT, author.handle)).toBe(false);
    expect(await inReviews(KNIGHT, author.handle)).toBe(true);
  });

  it('owner removal clears the public record but keeps the personal one', async () => {
    const author = await player();
    const attemptId = uniqueId('a');
    await api.finish({ ticket: author.ticket, attemptId });
    const { res } = await api.decide(KNIGHT, author.handle, 'public', false, attemptId);
    expect(await res.json()).toEqual({ changed: true });
    expect(await inRanking(KNIGHT, author.handle)).toBe(false);
    const mine = await api.mine(KNIGHT, author.cookie);
    expect(mine.public).toBeNull();
    expect(mine.personal).not.toBeNull();
  });

  it('reporting an unknown handle changes nothing', async () => {
    const reporter = await api.newAccount(uniqueId('u'));
    const { res, rows } = await api.report(KNIGHT, reporter.cookie, uniqueId('z'));
    expect(await res.json()).toEqual({ hidden: false });
    expect(rows).toBe(0);
  });

  it('reporting a player without a public mark changes nothing', async () => {
    const author = await player();
    await api.finish({ ticket: author.ticket, mode: 'room' });
    const reports = await api.reportByMany(KNIGHT, author.handle, 3);
    expect(reports.map((r) => [r.hidden, r.rows])).toEqual([[false, 0], [false, 0], [false, 0]]);
  });

  it('one and two reports leave the record visible and out of the queue', async () => {
    const author = await published(100);
    for (let i = 0; i < 2; i++) {
      const [counted] = await api.reportByMany(QUIET, author.handle, 1);
      expect(counted!.hidden).toBe(false);
      expect(await inRanking(QUIET, author.handle)).toBe(true);
      expect(await inReviews(QUIET, author.handle)).toBe(false);
      expect((await api.mine(QUIET, author.cookie)).inReview).toBe(false);
    }
    expect((await api.reportByMany(QUIET, author.handle, 1))[0]!.hidden).toBe(true);
    expect(await inRanking(QUIET, author.handle)).toBe(false);
    expect(await inReviews(QUIET, author.handle)).toBe(true);
    const [late] = await api.reportByMany(QUIET, author.handle, 1);
    expect(late).toMatchObject({ hidden: true, rows: 0 });
  });

  it('one account reporting three times counts once', async () => {
    const author = await published(101);
    const reporter = await api.newAccount(uniqueId('q'));
    for (let i = 0; i < 3; i++) expect((await report(reporter, author.handle)).hidden).toBe(false);
    expect(await inRanking(QUIET, author.handle)).toBe(true);
    const others = await api.reportByMany(QUIET, author.handle, 2);
    expect(others.map((r) => r.hidden)).toEqual([false, true]);
  });

  it('a self-report does not count', async () => {
    const author = await published(102);
    expect(await report(author, author.handle)).toEqual({ hidden: false, rows: 0 });
    await api.reportByMany(QUIET, author.handle, 2);
    expect(await report(author, author.handle)).toEqual({ hidden: false, rows: 0 });
    expect(await inRanking(QUIET, author.handle)).toBe(true);
  });

  it('a better mark keeps the reports already counted', async () => {
    const author = await published(104);
    await api.reportByMany(QUIET, author.handle, 2);
    await publish(author, 103);
    expect((await api.mine(QUIET, author.cookie)).public).toMatchObject({ timeMs: 103, state: 'ok' });
    expect((await api.reportByMany(QUIET, author.handle, 1))[0]!.hidden).toBe(true);
    expect(await inRanking(QUIET, author.handle)).toBe(false);
  });

  it('owner approval clears the reports: a later mark needs three new ones', async () => {
    const author = await published(107);
    await api.reportByMany(QUIET, author.handle, 2);
    await api.decide(QUIET, author.handle, 'public', true, author.attemptId);
    await publish(author, 106);
    const later = await api.reportByMany(QUIET, author.handle, 3);
    expect(later.map((r) => r.hidden)).toEqual([false, false, true]);
  });

  it('owner removal clears the reports: a new mark needs three new ones', async () => {
    const author = await published(108);
    const before = await api.reportByMany(QUIET, author.handle, 2);
    await api.decide(QUIET, author.handle, 'public', false, author.attemptId);
    await publish(author, 109);
    for (const reporter of before) expect(await report(reporter, author.handle)).toEqual({ hidden: false, rows: 1 });
    expect(await inRanking(QUIET, author.handle)).toBe(true);
    expect((await api.reportByMany(QUIET, author.handle, 1))[0]!.hidden).toBe(true);
  });

  it('rejecting a pending mark keeps the reports of the public one', async () => {
    const author = await published(111);
    await api.reportByMany(QUIET, author.handle, 2);
    const pending = await publish(author, 110, 'suspect');
    const { res } = await api.decide(QUIET, author.handle, 'pending', false, pending);
    expect(await res.json()).toEqual({ changed: true });
    expect((await api.reportByMany(QUIET, author.handle, 1))[0]!.hidden).toBe(true);
  });

  it('never tells anyone who reported', async () => {
    const author = await published(112);
    const read = async (path: string, headers?: Record<string, string>) => (await api.get(path, headers)).text();
    const views = async () => [
      await read(`/api/records/${QUIET}/me`, { Cookie: author.cookie }),
      await read('/api/accounts/me/records', { Cookie: author.cookie }),
      await read(`/api/records/${QUIET}`),
      await read('/api/admin/reviews', { Authorization: `Bearer ${ADMIN}` }),
    ];
    const first = await api.reportByMany(QUIET, author.handle, 2);
    const visible = await views();
    expect(visible[2]).toContain(author.handle);
    const third = await api.reportByMany(QUIET, author.handle, 1);
    const hidden = await views();
    expect(hidden[3]).toContain(author.handle);
    for (const reporter of [...first, ...third]) {
      for (const body of [...visible, ...hidden]) expect(body).not.toContain(reporter.handle);
    }
  });
});

describe('admin and debug routes', () => {
  const decision = { attemptId: 'none', board: KNIGHT, handle: 'nobody', target: 'public', approve: true };

  it('answer 404 without the right Bearer token', async () => {
    expect((await api.get('/api/admin/reviews')).status).toBe(404);
    expect((await api.get('/api/admin/reviews', { Authorization: 'Bearer wrong' })).status).toBe(404);
    expect((await api.get('/api/admin/reviews', { Authorization: ADMIN })).status).toBe(404);
    expect((await api.post('/api/admin/reviews', decision)).status).toBe(404);
    expect((await api.post('/api/admin/reviews', decision, { Authorization: 'Bearer wrong' })).status).toBe(404);
  });

  it('accept the right token and validate the decision body', async () => {
    expect((await api.get('/api/admin/reviews', { Authorization: `Bearer ${ADMIN}` })).status).toBe(200);
    const auth = { Authorization: `Bearer ${ADMIN}` };
    expect((await api.post('/api/admin/reviews', { ...decision, board: 'bogus' }, auth)).status).toBe(400);
    expect((await api.post('/api/admin/reviews', { ...decision, target: 'x' }, auth)).status).toBe(400);
    expect((await api.post('/api/admin/reviews', { ...decision, approve: 'yes' }, auth)).status).toBe(400);
    expect((await api.post('/api/admin/reviews', { ...decision, attemptId: undefined }, auth)).status).toBe(400);
    expect((await api.post('/api/admin/reviews', decision, auth)).status).toBe(409);
  });

  it('only accept the documented methods', async () => {
    expect((await api.get('/api/debug/attempt-finished')).status).toBe(405);
    expect((await api.post('/api/records/knight-tour-8', {})).status).toBe(405);
  });
});

async function seedBoard(size: number, count: number) {
  const players = [];
  for (let i = 0; i < count; i++) {
    const p = await player();
    await api.finish({ ticket: p.ticket, seed: `${size}:a1`, result: { won: true, timeMs: 1000 * (i + 1) } });
    players.push(p);
  }
  return players;
}

type MineRank = { rank: number | null; pendingAt: number | null; inReview: boolean };
const mineRank = async (board: string, cookie: string) => (await api.get(`/api/records/${board}/me`, { Cookie: cookie })).json() as Promise<MineRank>;

describe('top 10, rank and pendingAt', () => {
  it('the ranking returns exactly the best 10 in order and /me gives the rank beyond the top', async () => {
    const players = await seedBoard(6, 12);
    const entries = await api.ranking('knight-tour-6');
    expect(entries).toHaveLength(10);
    expect(entries.map((e) => e.handle)).toEqual(players.slice(0, 10).map((p) => p.handle));
    expect(entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect((await mineRank('knight-tour-6', players[0]!.cookie)).rank).toBe(1);
    expect((await mineRank('knight-tour-6', players[11]!.cookie)).rank).toBe(12);
  });

  it('/me/records lists the 5 ranked boards with the same fields as /me', async () => {
    const players = await seedBoard(5, 3);
    const target = players[2]!;
    const res = await api.get('/api/accounts/me/records', { Cookie: target.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { handle: string; boards: ({ board: string; rank: number | null; pendingAt: number | null; inReview: boolean; personal: unknown; public: unknown })[] };
    expect(body.handle).toBe(target.handle);
    expect(body.boards.map((b) => b.board)).toEqual(['knight-tour-5', 'knight-tour-6', 'knight-tour-8', 'magic-square-3', 'magic-square-4']);
    const five = body.boards[0]!;
    expect(five.rank).toBe(3);
    expect(five.personal).toMatchObject({ timeMs: 3000 });
    expect(five.public).toMatchObject({ timeMs: 3000, state: 'ok' });
    expect(five.inReview).toBe(false);
    expect(five.pendingAt).toBeNull();
    for (const b of body.boards.slice(1)) expect(b).toMatchObject({ rank: null, personal: null, public: null, pendingAt: null, inReview: false });
  });

  it('/me/records is 401 without a cookie', async () => {
    expect((await api.get('/api/accounts/me/records')).status).toBe(401);
  });

  it('rank is null and pendingAt is set for a suspect attempt awaiting review', async () => {
    const p = await player();
    const at = Date.now();
    await api.finish({ ticket: p.ticket, verdict: 'suspect', seed: '6:a1', startedAt: at, result: { won: true, timeMs: 500 } });
    const mine = await mineRank('knight-tour-6', p.cookie);
    expect(mine.rank).toBeNull();
    expect(mine.inReview).toBe(true);
    expect(typeof mine.pendingAt).toBe('number');
    const all = (await (await api.get('/api/accounts/me/records', { Cookie: p.cookie })).json()) as { boards: { board: string; pendingAt: number | null }[] };
    expect(all.boards.find((b) => b.board === 'knight-tour-6')!.pendingAt).toBe(mine.pendingAt);
    await api.decide('knight-tour-6', p.handle, 'pending', true);
    const after = await mineRank('knight-tour-6', p.cookie);
    expect(after.pendingAt).toBeNull();
    expect(after.rank).toBe(1);
  });

  it('a reported record leaves the standings: its owner has no rank and those below move up', async () => {
    const [first, second, third] = [await player(), await player(), await player()];
    for (const [p, timeMs] of [[first, 10], [second, 20], [third, 30]] as const) {
      await api.finish({ ticket: p.ticket, seed: '6:a1', result: { won: true, timeMs } });
    }
    expect((await mineRank('knight-tour-6', second.cookie)).rank).toBe(2);
    expect((await mineRank('knight-tour-6', third.cookie)).rank).toBe(3);
    expect((await api.reportByMany('knight-tour-6', second.handle, 3)).at(-1)!.hidden).toBe(true);
    const hidden = await mineRank('knight-tour-6', second.cookie);
    expect(hidden.rank).toBeNull();
    expect(hidden.inReview).toBe(true);
    expect((await mineRank('knight-tour-6', first.cookie)).rank).toBe(1);
    expect((await mineRank('knight-tour-6', third.cookie)).rank).toBe(2);
    const top = await api.ranking('knight-tour-6');
    expect(top.slice(0, 2).map((e) => e.handle)).toEqual([first.handle, third.handle]);
  });
});
