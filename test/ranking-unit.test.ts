import { describe, expect, it, vi } from 'vitest';
import { normalizeHandle, normalizeRecoveryCode, recoveryCode, sign, verify } from '../src/server/accounts/tokens';
import { SESSION_COOKIE, clearedSessionCookie, readCookie, sessionCookie, sessionHandle, sessionKey } from '../src/server/accounts/session';
import { CODE_CHANGE_TTL_MS, issueCodeChange, readCodeChange } from '../src/server/accounts/code-change';
import { worstVerdict } from '../src/server/records/verdicts';
import { TICKET_START_WINDOW_MS, issueTicket, readTicket, startedInWindow } from '../src/server/records/ticket';
import { isAutomated, parseSignals } from '../src/server/security/signals';
import { verifyTurnstile } from '../src/server/security/turnstile';
import type { AnticheatResult } from '../src/anticheat/contract';
import { RANKED_BOARDS, boardGame, boardKey, compareMarks, isBetter, markFrom, sizedBoard } from '../src/shared/boards';
import { randomTrialSeed } from '../src/server/games/seeds';

const SECRET = 'unit-secret';
const DUMMY = 'XXXX.DUMMY.TOKEN.XXXX';
const CODE_HASH = 'a'.repeat(64);
const NEXT_HASH = 'b'.repeat(64);
const open = async () => true;
const withSession = (token: string) => new Request('http://localhost/', { headers: { Cookie: `${SESSION_COOKIE}=${token}` } });

describe('boardKey', () => {
  it('maps knight tour seeds to their size', () => {
    expect(boardKey('knight-tour', 'e4')).toBe('knight-tour-8');
    expect(boardKey('knight-tour', 'a1')).toBe('knight-tour-8');
    expect(boardKey('knight-tour', '5:a1')).toBe('knight-tour-5');
    expect(boardKey('knight-tour', '6:c3')).toBe('knight-tour-6');
    expect(boardKey('knight-tour', '8:d4')).toBe('knight-tour-8');
    expect(boardKey('knight-tour', '7:h8')).toBeNull();
  });
  it('maps magic square seeds to their order', () => {
    expect(boardKey('magic-square', '3')).toBe('magic-square-3');
    expect(boardKey('magic-square', '3:0=8')).toBe('magic-square-3');
    expect(boardKey('magic-square', '4')).toBe('magic-square-4');
    expect(boardKey('magic-square', '5')).toBeNull();
  });
  it('rejects unknown games, sizes and malformed seeds', () => {
    for (const [game, seed] of [
      ['knight-tour', '4:a1'],
      ['knight-tour', '9:a1'],
      ['knight-tour', 'i1'],
      ['knight-tour', 'a9'],
      ['knight-tour', ''],
      ['knight-tour', 'e4x'],
      ['knight-tour', '6:'],
      ['magic-square', '5'],
      ['magic-square', 'x'],
      ['magic-square', ''],
      ['three-in-a-row', 'e4'],
    ] as const) {
      expect(boardKey(game, seed), `${game} ${seed}`).toBeNull();
    }
    expect(boardKey('knight-tour', null)).toBeNull();
    expect(boardKey('knight-tour', undefined)).toBeNull();
  });
});

describe('sizedBoard', () => {
  it('names the board of a ranked size and nothing else', () => {
    expect(sizedBoard('knight-tour', 5)).toBe('knight-tour-5');
    expect(sizedBoard('magic-square', 4)).toBe('magic-square-4');
    for (const [game, size] of [['knight-tour', 4], ['knight-tour', 9], ['magic-square', 5], ['magic-square', 8], ['knight-tour', 5.5]] as const) {
      expect(sizedBoard(game, size), `${game} ${size}`).toBeNull();
    }
  });

  it.each(RANKED_BOARDS)('real seeds of %s map back to it', (board) => {
    const game = boardGame(board);
    const size = Number(board.at(-1));
    expect(sizedBoard(game, size)).toBe(board);
    for (let i = 0; i < 200; i++) {
      const seed = randomTrialSeed(game, size);
      expect(boardKey(game, seed), seed).toBe(board);
    }
  });
});

describe('markFrom', () => {
  it('accepts a won result with or without score', () => {
    expect(markFrom({ won: true, timeMs: 1000 })).toEqual({ won: true, score: null, timeMs: 1000 });
    expect(markFrom({ won: true, timeMs: 0, score: 7 })).toEqual({ won: true, score: 7, timeMs: 0 });
  });

  it('refuses an attempt given up before the first move', () => {
    expect(markFrom({ won: false, timeMs: 0, score: 1 })).toBeNull();
    expect(markFrom({ won: false, timeMs: 1, score: 2 })).toEqual({ won: false, score: 2, timeMs: 1 });
  });

  it('accepts an unwon result only with a score', () => {
    expect(markFrom({ won: false, timeMs: 1000, score: 12 })).toEqual({ won: false, score: 12, timeMs: 1000 });
    expect(markFrom({ won: false, timeMs: 1000 })).toBeNull();
    expect(markFrom({ timeMs: 1000 })).toBeNull();
  });
  it('rejects bad timeMs', () => {
    for (const timeMs of [-1, 1.5, Number.NaN, Infinity, 24 * 60 * 60 * 1000 + 1, '5' as unknown as number, undefined]) {
      expect(markFrom({ won: true, timeMs } as AnticheatResult), String(timeMs)).toBeNull();
    }
    expect(markFrom({ won: true, timeMs: 24 * 60 * 60 * 1000 })).not.toBeNull();
  });
  it('drops an invalid score and so rejects an unwon result', () => {
    expect(markFrom({ won: true, timeMs: 5, score: -1 })?.score).toBeNull();
    expect(markFrom({ won: true, timeMs: 5, score: 1.5 })?.score).toBeNull();
    expect(markFrom({ won: true, timeMs: 5, score: 10_001 })?.score).toBeNull();
    expect(markFrom({ won: false, timeMs: 5, score: 10_001 })).toBeNull();
    expect(markFrom({ won: true, timeMs: 5, score: 10_000 })?.score).toBe(10_000);
  });
  it('rejects missing results', () => {
    expect(markFrom(null)).toBeNull();
    expect(markFrom(undefined)).toBeNull();
  });
});

describe('compareMarks', () => {
  const m = (won: boolean, score: number | null, timeMs: number) => ({ won, score, timeMs });
  it('puts won before unwon', () => {
    expect(compareMarks(m(true, null, 9999), m(false, 50, 1))).toBeLessThan(0);
    expect(compareMarks(m(false, 50, 1), m(true, null, 9999))).toBeGreaterThan(0);
  });
  it('prefers more score, then less time', () => {
    expect(compareMarks(m(true, 10, 500), m(true, 5, 100))).toBeLessThan(0);
    expect(compareMarks(m(true, 5, 100), m(true, 5, 200))).toBeLessThan(0);
    expect(compareMarks(m(true, 5, 100), m(true, 5, 100))).toBe(0);
  });
  it('ranks a scoreless win below a scored win', () => {
    expect(compareMarks(m(true, 0, 100), m(true, null, 100))).toBeLessThan(0);
  });
  it('isBetter is strict and treats no current mark as beaten', () => {
    expect(isBetter(m(true, null, 100), null)).toBe(true);
    expect(isBetter(m(true, null, 100), m(true, null, 100))).toBe(false);
    expect(isBetter(m(true, null, 99), m(true, null, 100))).toBe(true);
  });
});

describe('worstVerdict', () => {
  it('returns the most severe verdict', () => {
    expect(worstVerdict()).toBe('ok');
    expect(worstVerdict('ok', 'ok')).toBe('ok');
    expect(worstVerdict('ok', 'suspect')).toBe('suspect');
    expect(worstVerdict('suspect', 'ok')).toBe('suspect');
    expect(worstVerdict('suspect', 'reject', 'ok')).toBe('reject');
    expect(worstVerdict('reject', 'suspect')).toBe('reject');
  });
});

describe('sign and verify', () => {
  it('round-trips fields', async () => {
    const token = await sign(SECRET, 'p', ['a', 'b']);
    expect(await verify(SECRET, 'p', token, 2)).toEqual(['a', 'b']);
  });
  it('rejects a tampered payload, a tampered mac and a wrong secret', async () => {
    const token = await sign(SECRET, 'p', ['alice', '1']);
    expect(await verify(SECRET, 'p', token.replace('alice', 'bobby'), 2)).toBeNull();
    expect(await verify(SECRET, 'p', `${token.slice(0, -2)}AA`, 2)).toBeNull();
    expect(await verify('other-secret', 'p', token, 2)).toBeNull();
  });
  it('rejects the wrong purpose, field count and non-string or oversized input', async () => {
    const token = await sign(SECRET, 'p', ['a', 'b']);
    expect(await verify(SECRET, 'q', token, 2)).toBeNull();
    expect(await verify(SECRET, 'p', token, 3)).toBeNull();
    expect(await verify(SECRET, 'p', 42, 2)).toBeNull();
    expect(await verify(SECRET, 'p', null, 2)).toBeNull();
    expect(await verify(SECRET, 'p', 'a.b.!!!', 2)).toBeNull();
    expect(await verify(SECRET, 'p', 'x'.repeat(513), 2)).toBeNull();
  });
  it('an account cookie never verifies as a ticket and a ticket never as a session', async () => {
    const request = new Request('http://localhost/api/x');
    const cookie = (await sessionCookie(request, SECRET, 'alice', CODE_HASH)).split(';')[0]!;
    const token = cookie.slice(`${SESSION_COOKIE}=`.length);
    expect(await readTicket(SECRET, token)).toBeNull();
    const ticket = await issueTicket(SECRET, 'alice', 'knight-tour', false);
    const asCookie = new Request('http://localhost/api/x', { headers: { Cookie: `${SESSION_COOKIE}=${ticket}` } });
    expect(await sessionHandle(asCookie, SECRET, open)).toBeNull();
  });
});

describe('session cookie', () => {
  it('is HttpOnly and SameSite=Lax, and Secure only over https', async () => {
    const http = await sessionCookie(new Request('http://localhost/'), SECRET, 'alice', CODE_HASH);
    expect(http).toContain('HttpOnly');
    expect(http).toContain('SameSite=Lax');
    expect(http).not.toContain('Secure');
    expect(await sessionCookie(new Request('https://pawnguin.test/'), SECRET, 'alice', CODE_HASH)).toContain('Secure');
  });
  it('reads back the handle and clears with Max-Age=0', async () => {
    const cookie = (await sessionCookie(new Request('http://localhost/'), SECRET, 'alice', CODE_HASH)).split(';')[0]!;
    const request = new Request('http://localhost/', { headers: { Cookie: `other=1; ${cookie}` } });
    expect(readCookie(request, SESSION_COOKIE)).not.toBeNull();
    expect(await sessionHandle(request, SECRET, open)).toBe('alice');
    expect(await sessionHandle(request, undefined, open)).toBeNull();
    expect(clearedSessionCookie(new Request('http://localhost/'))).toContain('Max-Age=0');
  });

  async function session() {
    const cookie = (await sessionCookie(new Request('http://localhost/'), SECRET, 'alice', CODE_HASH)).split(';')[0]!;
    return withSession(cookie.slice(`${SESSION_COOKIE}=`.length));
  }

  it('asks whether the session is still open with the key of the code', async () => {
    const isOpen = vi.fn(async () => false);
    expect(await sessionHandle(await session(), SECRET, isOpen)).toBeNull();
    expect(isOpen).toHaveBeenCalledWith('alice', await sessionKey(CODE_HASH));
    expect(await sessionKey(CODE_HASH)).not.toBe(await sessionKey(NEXT_HASH));
  });

  it('propagates a failed check instead of answering with the handle', async () => {
    const failing = async (): Promise<boolean> => {
      throw new Error('storage down');
    };
    await expect(sessionHandle(await session(), SECRET, failing)).rejects.toThrow('storage down');
  });

  // Its accounts object has only the session check, so any other call to it throws.
  async function apiWith(isSessionOpen: () => Promise<boolean>) {
    const limiter = { limit: async () => ({ success: true }) };
    const accounts = { getByName: () => ({ isSessionOpen }) };
    const env = { ACCOUNT_SECRET: SECRET, TURNSTILE_SECRET: 'x', ACCOUNT_LIMITER: limiter, LOOKUP_LIMITER: limiter, ACCOUNTS: accounts };
    // Imported by URL because this module needs the Workers types, which the tests' tsconfig leaves out.
    const { handleRankingApi } = await import(new URL('../src/server/ranking-api.ts', import.meta.url).href);
    return (request: Request): Promise<Response> => handleRankingApi(request, env);
  }

  it('answers closed on /me with that one check, leaving the cookie', async () => {
    const isOpen = vi.fn(async () => false);
    const handle = await apiWith(isOpen);
    const res = await handle(new Request('http://localhost/api/accounts/me', { headers: (await session()).headers }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ handle: null, closed: true });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(isOpen).toHaveBeenCalledTimes(1);
  });

  it('answers 503 on every account route when the check fails', async () => {
    const handle = await apiWith(async () => {
      throw new Error('storage down');
    });
    const Cookie = (await session()).headers.get('Cookie')!;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const [method, path] of [
      ['GET', '/api/accounts/me'],
      ['GET', '/api/accounts/me/records'],
      ['POST', '/api/accounts/code'],
      ['GET', '/api/records/knight-tour-8/me'],
      ['POST', '/api/ranked/ticket'],
      ['POST', '/api/records/knight-tour-8/report'],
    ] as const) {
      const res = await handle(new Request(`http://localhost${path}`, { method, headers: { Cookie, Origin: 'http://localhost' } }));
      expect(res.status, path).toBe(503);
      expect(await res.json(), path).toEqual({ error: 'unavailable' });
    }
    logged.mockRestore();
  });

  it('rejects a cookie in the old format without checking it', async () => {
    const isOpen = vi.fn(open);
    const legacy = await sign(SECRET, 'account-v1', ['alice', String(Date.now())]);
    const oldPurpose = await sign(SECRET, 'account-v1', ['alice', String(Date.now()), await sessionKey(CODE_HASH)]);
    expect(await sessionHandle(withSession(legacy), SECRET, isOpen)).toBeNull();
    expect(await sessionHandle(withSession(oldPurpose), SECRET, isOpen)).toBeNull();
    expect(isOpen).not.toHaveBeenCalled();
  });
});

describe('code change proof', () => {
  const issued = 1_000_000;
  const proof = () => issueCodeChange(SECRET, 'alice', CODE_HASH, NEXT_HASH, issued);

  it('round-trips the handle and both hashes', async () => {
    expect(await readCodeChange(SECRET, await proof(), issued)).toEqual({ handle: 'alice', currentHash: CODE_HASH, nextHash: NEXT_HASH, expired: false });
  });

  it('expires just after ten minutes', async () => {
    const token = await proof();
    expect(CODE_CHANGE_TTL_MS).toBe(600_000);
    expect((await readCodeChange(SECRET, token, issued + CODE_CHANGE_TTL_MS))?.expired).toBe(false);
    expect((await readCodeChange(SECRET, token, issued + CODE_CHANGE_TTL_MS + 1))?.expired).toBe(true);
  });

  it('rejects tampered, foreign-secret, non-string and bad-handle proofs', async () => {
    const token = await proof();
    expect(await readCodeChange(SECRET, token.replace(NEXT_HASH, CODE_HASH), issued)).toBeNull();
    expect(await readCodeChange('nope', token, issued)).toBeNull();
    expect(await readCodeChange(SECRET, undefined, issued)).toBeNull();
    expect(await readCodeChange(SECRET, await issueCodeChange(SECRET, 'A!', CODE_HASH, NEXT_HASH, issued), issued)).toBeNull();
  });

  it('a ticket or a cookie never reads as a proof, nor a proof as either', async () => {
    const cookie = (await sessionCookie(new Request('http://localhost/'), SECRET, 'alice', CODE_HASH)).split(';')[0]!;
    expect(await readCodeChange(SECRET, cookie.slice(`${SESSION_COOKIE}=`.length))).toBeNull();
    expect(await readCodeChange(SECRET, await issueTicket(SECRET, 'alice', 'knight-tour', false))).toBeNull();
    const token = await issueCodeChange(SECRET, 'alice', CODE_HASH, NEXT_HASH);
    expect(await readTicket(SECRET, token)).toBeNull();
    expect(await sessionHandle(withSession(token), SECRET, open)).toBeNull();
  });

  it('is signed for code-change-v1, not the purpose of the old recovery proof', async () => {
    const fields = ['alice', CODE_HASH, NEXT_HASH, String(issued)];
    expect(await readCodeChange(SECRET, await sign(SECRET, 'code-change-v1', fields), issued)).toMatchObject({ handle: 'alice' });
    expect(await readCodeChange(SECRET, await sign(SECRET, 'recover-v1', fields), issued)).toBeNull();
  });

  it('is told apart by its purpose, not only by its number of fields', async () => {
    const otherPurpose = await sign(SECRET, 'account-v2', ['alice', CODE_HASH, NEXT_HASH, String(issued)]);
    expect(await readCodeChange(SECRET, otherPurpose, issued)).toBeNull();
    const asSession = await sign(SECRET, 'code-change-v1', ['alice', String(Date.now()), await sessionKey(CODE_HASH)]);
    expect(await sessionHandle(withSession(asSession), SECRET, open)).toBeNull();
  });
});

describe('readTicket and startedInWindow', () => {
  it('round-trips a ticket', async () => {
    const token = await issueTicket(SECRET, 'alice', 'magic-square', true, 1_000_000);
    expect(await readTicket(SECRET, token)).toMatchObject({ handle: 'alice', game: 'magic-square', issuedAt: 1_000_000, automated: true });
    const human = await readTicket(SECRET, await issueTicket(SECRET, 'alice', 'knight-tour', false));
    expect(human?.automated).toBe(false);
  });
  it('issues a distinct nonce each time', async () => {
    const a = await readTicket(SECRET, await issueTicket(SECRET, 'alice', 'knight-tour', false));
    const b = await readTicket(SECRET, await issueTicket(SECRET, 'alice', 'knight-tour', false));
    expect(a?.nonce).not.toBe(b?.nonce);
  });
  it('rejects tampered, foreign-secret and non-string tickets', async () => {
    const token = await issueTicket(SECRET, 'alice', 'knight-tour', false);
    expect(await readTicket(SECRET, `${token}x`)).toBeNull();
    expect(await readTicket('nope', token)).toBeNull();
    expect(await readTicket(SECRET, undefined)).toBeNull();
    expect(await readTicket(SECRET, 'a.b.c.d.e.f')).toBeNull();
  });
  it('rejects a validly signed ticket with a bad game or handle', async () => {
    const badGame = await sign(SECRET, 'ranked-v1', ['alice', 'chess', '1', 'n', '0']);
    const badHandle = await sign(SECRET, 'ranked-v1', ['A!', 'knight-tour', '1', 'n', '0']);
    const badTime = await sign(SECRET, 'ranked-v1', ['alice', 'knight-tour', 'x', 'n', '0']);
    expect(await readTicket(SECRET, badGame)).toBeNull();
    expect(await readTicket(SECRET, badHandle)).toBeNull();
    expect(await readTicket(SECRET, badTime)).toBeNull();
  });
  it('window edges: 5 s of skew before, 2 minutes after, both inclusive', () => {
    const ticket = { handle: 'alice', game: 'knight-tour' as const, issuedAt: 1_000_000, nonce: 'n', automated: false };
    expect(startedInWindow(ticket, 1_000_000)).toBe(true);
    expect(startedInWindow(ticket, 1_000_000 - 5000)).toBe(true);
    expect(startedInWindow(ticket, 1_000_000 - 5001)).toBe(false);
    expect(startedInWindow(ticket, 1_000_000 + TICKET_START_WINDOW_MS)).toBe(true);
    expect(startedInWindow(ticket, 1_000_000 + TICKET_START_WINDOW_MS + 1)).toBe(false);
    expect(TICKET_START_WINDOW_MS).toBe(120_000);
  });
});

describe('normalizeHandle', () => {
  it('lowercases and trims valid handles', () => {
    expect(normalizeHandle('  Alice_01 ')).toBe('alice_01');
    expect(normalizeHandle('abc')).toBe('abc');
    expect(normalizeHandle('a'.repeat(20))).toBe('a'.repeat(20));
  });
  it('rejects bad handles', () => {
    for (const bad of ['ab', 'a'.repeat(21), 'a b c', 'ñandú', 'a-b-c', '', '   ', 5, null, undefined, {}]) {
      expect(normalizeHandle(bad), String(bad)).toBeNull();
    }
  });
});

describe('recovery code', () => {
  it('has five groups of four from the unambiguous alphabet', () => {
    for (let i = 0; i < 50; i++) expect(recoveryCode()).toMatch(/^([A-HJKMNP-Z2-9]{4}-){4}[A-HJKMNP-Z2-9]{4}$/);
  });
  it('differs between calls', () => {
    expect(recoveryCode()).not.toBe(recoveryCode());
  });
  it('normalizes back to itself from sloppy input', () => {
    const code = recoveryCode();
    expect(normalizeRecoveryCode(code)).toBe(code);
    expect(normalizeRecoveryCode(code.toLowerCase())).toBe(code);
    expect(normalizeRecoveryCode(code.replaceAll('-', ' '))).toBe(code);
    expect(normalizeRecoveryCode(code.replaceAll('-', ''))).toBe(code);
  });
  it('rejects wrong length, ambiguous characters and non-strings', () => {
    expect(normalizeRecoveryCode('ABCD-EFGH')).toBeNull();
    expect(normalizeRecoveryCode('0'.repeat(20))).toBeNull();
    expect(normalizeRecoveryCode('I'.repeat(20))).toBeNull();
    expect(normalizeRecoveryCode(12)).toBeNull();
    expect(normalizeRecoveryCode(undefined)).toBeNull();
  });
});

describe('signals', () => {
  it('parses only well-formed boolean signals', () => {
    expect(parseSignals({ webdriver: false, trustedClick: true })).toEqual({ webdriver: false, trustedClick: true });
    for (const bad of [null, undefined, 'x', 5, {}, { webdriver: false }, { webdriver: 'no', trustedClick: true }, { webdriver: false, trustedClick: 1 }]) {
      expect(parseSignals(bad)).toBeNull();
    }
  });
  it('treats missing signals as automated', () => {
    expect(isAutomated(null)).toBe(true);
    expect(isAutomated(parseSignals(undefined))).toBe(true);
    expect(isAutomated({ webdriver: true, trustedClick: true })).toBe(true);
    expect(isAutomated({ webdriver: false, trustedClick: false })).toBe(true);
    expect(isAutomated({ webdriver: false, trustedClick: true })).toBe(false);
  });
});

describe('verifyTurnstile with Cloudflare test secrets', () => {
  const PASS = '1x0000000000000000000000000000000AA';
  const FAIL = '2x0000000000000000000000000000000AA';
  const SPENT = '3x0000000000000000000000000000000AA';
  it('always-pass secret accepts only the dummy token', async () => {
    expect(await verifyTurnstile(PASS, DUMMY, null, 'account')).toBe(true);
    expect(await verifyTurnstile(PASS, DUMMY, '1.2.3.4', 'ranked')).toBe(true);
    expect(await verifyTurnstile(PASS, 'other-token', null, 'account')).toBe(false);
  });
  it('always-fail and already-spent secrets reject the dummy token', async () => {
    expect(await verifyTurnstile(FAIL, DUMMY, null, 'account')).toBe(false);
    expect(await verifyTurnstile(SPENT, DUMMY, null, 'account')).toBe(false);
  });
  it('rejects empty, non-string and oversized tokens', async () => {
    expect(await verifyTurnstile(PASS, '', null, 'account')).toBe(false);
    expect(await verifyTurnstile(PASS, undefined, null, 'account')).toBe(false);
    expect(await verifyTurnstile(PASS, 'x'.repeat(2049), null, 'account')).toBe(false);
  });
});
