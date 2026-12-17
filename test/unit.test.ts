import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkAttempt } from '../src/server/anticheat';
import type { AnticheatRequest } from '../src/anticheat/contract';
import { CODE_ALPHABET, cleanName, normalizeCode, parseClientMessage } from '../src/shared/protocol';
import { GAME_ID, applyMove, initialBoard, outcomeOf, parseMove, type BoardState } from '../src/server/games/three-in-a-row';
import { randomCode, randomId, randomToken, sha256Hex } from '../src/server/random';
import type { Mark } from '../src/shared/protocol';

describe('normalizeCode', () => {
  it('uppercases and strips spaces and dashes', () => {
    expect(normalizeCode('ab-cd')).toBe('ABCD');
    expect(normalizeCode(' a b c d ')).toBe('ABCD');
    expect(normalizeCode('2345')).toBe('2345');
  });
  it('rejects wrong length and ambiguous characters', () => {
    for (const bad of ['', 'ABC', 'ABCDE', 'ABC0', 'ABCO', 'ABC1', 'ABCI', 'AB_D', 'ÁBCD']) {
      expect(normalizeCode(bad), bad).toBeNull();
    }
  });
});

describe('cleanName', () => {
  it('rejects non-strings and empty results', () => {
    for (const v of [undefined, null, 5, {}, [], '', '   ', '\u0000\u0007', '​']) expect(cleanName(v)).toBeNull();
  });
  it('removes control and format characters', () => {
    expect(cleanName('a\u0000b\u0007c​d')).toBe('abcd');
  });
  it('collapses whitespace and trims', () => {
    expect(cleanName('  Ana \t\n  María   ')).toBe('Ana María');
  });
  it('caps at 24 characters', () => {
    expect(cleanName('x'.repeat(40))).toBe('x'.repeat(24));
    expect(cleanName('x'.repeat(24))).toBe('x'.repeat(24));
  });
  it('counts emoji by code point', () => {
    const out = cleanName('😀'.repeat(30))!;
    expect(Array.from(out)).toHaveLength(24);
    expect(out).toBe('😀'.repeat(24));
  });
});

describe('parseClientMessage', () => {
  it('rejects bad input', () => {
    for (const raw of ['', 'nope', '{', '[]', '[{"t":"sit"}]', 'null', '5', '"sit"', '{}', '{"t":"fly"}', '{"t":5}']) {
      expect(parseClientMessage(raw), raw).toBeNull();
    }
  });
  it('rejects ArrayBuffer input', () => {
    expect(parseClientMessage(new TextEncoder().encode('{"t":"sit"}').buffer as ArrayBuffer)).toBeNull();
  });
  it('validates hello', () => {
    expect(parseClientMessage('{"t":"hello"}')).toBeNull();
    expect(parseClientMessage('{"t":"hello","name":5}')).toBeNull();
    expect(parseClientMessage('{"t":"hello","name":"a","token":5}')).toBeNull();
    expect(parseClientMessage('{"t":"hello","name":"a","token":null}')).toBeNull();
    expect(parseClientMessage(JSON.stringify({ t: 'hello', name: 'a', token: 'x'.repeat(129) }))).toBeNull();
    expect(parseClientMessage('{"t":"hello","name":"a"}')).toEqual({ t: 'hello', name: 'a' });
    expect(parseClientMessage(JSON.stringify({ t: 'hello', name: 'a', token: 'x'.repeat(128) }))).toEqual({
      t: 'hello',
      name: 'a',
      token: 'x'.repeat(128),
    });
  });
  it('parses simple messages and drops extra fields', () => {
    expect(parseClientMessage('{"t":"sit","playerId":"p","at":1}')).toEqual({ t: 'sit' });
    expect(parseClientMessage('{"t":"stand"}')).toEqual({ t: 'stand' });
    expect(parseClientMessage('{"t":"reset","x":1}')).toEqual({ t: 'reset' });
    expect(parseClientMessage('{"t":"hello","name":"a","playerId":"p","at":1}')).toEqual({ t: 'hello', name: 'a' });
    const move = parseClientMessage('{"t":"move","move":{"cell":4},"playerId":"p","at":1,"seq":9}');
    expect(move).toEqual({ t: 'move', move: { cell: 4 } });
    expect(move).not.toHaveProperty('playerId');
    expect(move).not.toHaveProperty('at');
  });
});

describe('three-in-a-row', () => {
  const play = (cells: number[]): BoardState => {
    let s = initialBoard();
    cells.forEach((cell, i) => {
      const r = applyMove(s, i % 2, { cell });
      if (!r.ok) throw new Error(`unexpected ${r.reason} at ${i}`);
      s = r.state;
    });
    return s;
  };

  it('parseMove accepts only integer cells 0-8', () => {
    expect(parseMove({ cell: 0 })).toEqual({ cell: 0 });
    expect(parseMove({ cell: 8, extra: 1 })).toEqual({ cell: 8 });
    for (const bad of [{ cell: -1 }, { cell: 9 }, { cell: 1.5 }, { cell: '4' }, { cell: null }, {}, null, undefined, 4, 'x', { cell: NaN }]) {
      expect(parseMove(bad), JSON.stringify(bad)).toBeNull();
    }
  });
  it('alternates turns and rejects out of turn', () => {
    const s0 = initialBoard();
    expect(applyMove(s0, 1, { cell: 0 })).toEqual({ ok: false, reason: 'not-your-turn' });
    const r = applyMove(s0, 0, { cell: 0 });
    expect(r.ok && r.state.turn).toBe(1);
    expect(r.ok && r.state.cells[0]).toBe(0);
    expect(s0.cells[0]).toBeNull(); // input not mutated
    if (r.ok) expect(applyMove(r.state, 0, { cell: 1 })).toEqual({ ok: false, reason: 'not-your-turn' });
  });
  it('rejects occupied cells', () => {
    const s = play([4]);
    expect(applyMove(s, 1, { cell: 4 })).toEqual({ ok: false, reason: 'occupied' });
  });
  it('detects a win and then reports game-over', () => {
    const s = play([0, 3, 1, 4, 2]);
    expect(s.outcome).toEqual({ kind: 'win', seat: 0, line: [0, 1, 2] });
    expect(applyMove(s, s.turn, { cell: 8 })).toEqual({ ok: false, reason: 'game-over' });
  });
  it('detects every line', () => {
    const lines = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
    for (const line of lines) {
      const cells: (Mark | null)[] = Array(9).fill(null);
      for (const i of line) cells[i] = 1;
      expect(outcomeOf(cells)).toEqual({ kind: 'win', seat: 1, line });
    }
  });
  it('detects a draw', () => {
    const s = play([0, 1, 2, 4, 3, 5, 7, 6, 8]);
    expect(s.outcome).toEqual({ kind: 'draw' });
    expect(outcomeOf(Array(9).fill(null))).toBeNull();
  });
  it('a win on the last cell is a win, not a draw', () => {
    const s = play([0, 1, 2, 3, 5, 4, 7, 6, 8]);
    expect(s.outcome).toEqual({ kind: 'win', seat: 0, line: [2, 5, 8] });
  });
  it('GAME_ID is stable', () => expect(GAME_ID).toBe('three-in-a-row'));
});

describe('random helpers', () => {
  it('randomCode uses only the alphabet and has length 4', () => {
    for (let i = 0; i < 2000; i++) {
      const code = randomCode();
      expect(code).toHaveLength(4);
      for (const ch of code) expect(CODE_ALPHABET).toContain(ch);
      expect(normalizeCode(code)).toBe(code);
    }
  });
  it('id, token and hash have the expected shape', async () => {
    expect(randomId()).toMatch(/^[a-z2-9]{12}$/);
    expect(randomToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(randomToken());
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('parseClientMessage move.clientTime', () => {
  const parse = (clientTime: unknown) => parseClientMessage(JSON.stringify({ t: 'move', move: { cell: 1 }, clientTime }));
  it('keeps a positive safe integer', () => {
    expect(parse(1_700_000_000_000)).toEqual({ t: 'move', move: { cell: 1 }, clientTime: 1_700_000_000_000 });
    expect(parse(1)).toEqual({ t: 'move', move: { cell: 1 }, clientTime: 1 });
  });
  it('drops anything else but keeps the move', () => {
    for (const v of ['123', -5, 0, 1.5, null, true, {}, [], 2 ** 53]) {
      expect(parse(v), JSON.stringify(v)).toEqual({ t: 'move', move: { cell: 1 } });
    }
    // NaN / Infinity serialise to null in JSON.
    expect(parseClientMessage('{"t":"move","move":{"cell":1}}')).toEqual({ t: 'move', move: { cell: 1 } });
  });
});

describe('checkAttempt', () => {
  const request: AnticheatRequest = {
    version: 1,
    roomId: 'r1',
    gameId: 'three-in-a-row',
    mode: 'room',
    playerId: 'p1',
    attemptId: 'r1.1.p1',
    startedAt: 1000,
    moves: [{ move: { cell: 0 }, serverTime: 1500, clientTime: 1400 }],
    result: { won: true, timeMs: 500 },
  };
  const FALLBACK = { response: { verdict: 'ok', reasons: [] }, source: 'fallback' };
  const fetcher = (impl: (url: string, init: RequestInit) => Promise<Response>) => {
    const fetch = vi.fn(impl);
    return { env: { ANTICHEAT: { fetch } as unknown as Fetcher }, fetch };
  };
  const reply = (status: number, body: unknown) => () => Promise.resolve(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));

  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  it('is ok with source none when unbound', async () => {
    expect(await checkAttempt({}, request)).toEqual({ response: { verdict: 'ok', reasons: [] }, source: 'none' });
  });
  it('relays ok / suspect / reject verdicts and reasons from the service', async () => {
    for (const [verdict, reasons] of [['ok', []], ['suspect', ['fast']], ['reject', ['a', 'b']]] as const) {
      const { env } = fetcher(reply(200, { verdict, reasons }));
      expect(await checkAttempt(env, request)).toEqual({ response: { verdict, reasons }, source: 'service' });
    }
  });
  it('keeps a reject sent with HTTP 400', async () => {
    const { env } = fetcher(reply(400, { verdict: 'reject', reasons: ['malformed:x'] }));
    expect(await checkAttempt(env, request)).toEqual({ response: { verdict: 'reject', reasons: ['malformed:x'] }, source: 'service' });
  });
  it('falls back on 500 without JSON, invalid JSON, throws and garbage verdicts', async () => {
    const cases = [
      reply(500, ''),
      reply(500, 'oops <html>'),
      reply(200, 'null'),
      reply(200, '[]'),
      reply(200, { verdict: 'maybe', reasons: [] }),
      reply(200, { verdict: 'ok' }),
      reply(200, { verdict: 'ok', reasons: 'x' }),
      reply(200, { verdict: 'suspect', reasons: ['a', 5] }),
      () => Promise.reject(new Error('down')),
      () => {
        throw new Error('sync boom');
      },
    ];
    for (const [i, impl] of cases.entries()) {
      const { env } = fetcher(impl);
      expect(await checkAttempt(env, request), `case ${i}`).toEqual(FALLBACK);
    }
  });
  it('caps reasons at 20 items and 200 chars', async () => {
    const { env } = fetcher(reply(200, { verdict: 'suspect', reasons: Array.from({ length: 30 }, (_, i) => `${i}`.padEnd(500, 'x')) }));
    const { response } = await checkAttempt(env, request);
    expect(response.reasons).toHaveLength(20);
    expect(response.reasons.every((r) => r.length === 200)).toBe(true);
    expect(response.reasons[0]!.startsWith('0x')).toBe(true);
  });
  it('sends a POST to https://anticheat/check with the exact JSON body', async () => {
    const { env, fetch } = fetcher(reply(200, { verdict: 'ok', reasons: [] }));
    await checkAttempt(env, request);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('https://anticheat/check');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(init.body).toBe(JSON.stringify(request));
  });
  it('aborts a slow service after timeoutMs and falls back', async () => {
    let signal: AbortSignal | undefined;
    const { env } = fetcher((_url, init) => {
      signal = init.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        signal!.addEventListener('abort', () => reject(new Error('aborted')));
      });
    });
    const t0 = Date.now();
    expect(await checkAttempt(env, request, 50)).toEqual(FALLBACK);
    const took = Date.now() - t0;
    expect(took).toBeGreaterThanOrEqual(40);
    expect(took).toBeLessThan(1000);
    expect(signal?.aborted).toBe(true);
  });
});
