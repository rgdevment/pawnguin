import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkAttempt, parseResponse } from '../src/server/anticheat';
import type { AnticheatRequest } from '../src/anticheat/contract';
import { assertContractRequest, assertDuelPair } from './contract';

interface Fixture {
  requests: { name: string; body: AnticheatRequest }[];
  responses: { name: string; status: number; body: unknown }[];
}

const fixture = JSON.parse(readFileSync(new URL('./fixtures/anticheat-contract.json', import.meta.url), 'utf8')) as Fixture;
const clone = <T>(v: T): T => structuredClone(v);
const byName = (name: string) => fixture.requests.find((r) => r.name.startsWith(name))!.body;

describe('anticheat contract fixture', () => {
  it('has requests for every reviewed game and every verdict', () => {
    expect(new Set(fixture.requests.map((r) => r.body.gameId))).toEqual(new Set(['knight-tour', 'magic-square', 'chess', 'checkers']));
    expect(fixture.responses.map((r) => (r.body as { verdict: string }).verdict).sort()).toEqual(['ok', 'reject', 'reject', 'suspect']);
  });

  for (const { name, body } of fixture.requests) {
    it(`request "${name}" is valid and replays`, () => {
      assertContractRequest(body);
    });
  }

  for (const { name, status, body } of fixture.responses) {
    it(`response "${name}" (${status}) parses`, () => {
      const parsed = parseResponse(body);
      expect(parsed).toEqual(body);
    });
  }

  it('checkAttempt still reads the verdict of the 400 response', async () => {
    const malformed = fixture.responses.find((r) => r.status === 400)!;
    const env = { ANTICHEAT: { fetch: async () => Response.json(malformed.body, { status: 400 }) } as unknown as Fetcher };
    const review = await checkAttempt(env, fixture.requests[0]!.body);
    expect(review.source).toBe('service');
    expect(review.response).toEqual(malformed.body);
  });
});

describe('assertContractRequest', () => {
  const mutations: [string, (r: Record<string, any>) => void][] = [
    ['wrong version', (r) => void (r['version'] = 2)],
    ['unknown mode', (r) => void (r['mode'] = 'party')],
    ['extra key', (r) => void (r['extra'] = 1)],
    ['missing seed', (r) => void delete r['seed']],
    ['unknown game', (r) => void (r['gameId'] = 'go')],
    ['a trial sent as a game for two', (r) => void (r['gameId'] = 'chess')],
    ['bad seed', (r) => void (r['seed'] = '4:a1')],
    ['fractional startedAt', (r) => void (r['startedAt'] = 1.5)],
    ['server time before start', (r) => void (r['moves'][0].serverTime = r['startedAt'] - 1)],
    ['decreasing server time', (r) => void (r['moves'][1].serverTime = r['moves'][0].serverTime - 1)],
    ['bad clientTime', (r) => void (r['moves'][0].clientTime = 1.5)],
    ['extra move key', (r) => void (r['moves'][0].extra = true)],
    ['wrong timeMs', (r) => void (r['result'].timeMs += 1)],
    ['wrong won', (r) => void (r['result'].won = !r['result'].won)],
    ['extra result key', (r) => void (r['result'].extra = 1)],
  ];
  for (const [name, mutate] of mutations) {
    it(`rejects: ${name}`, () => {
      const r = clone(byName('knight-tour won')) as unknown as Record<string, any>;
      mutate(r);
      expect(() => assertContractRequest(r)).toThrow();
    });
  }

  it('rejects an illegal jump, an uppercase square and a repeated square', () => {
    const jump = clone(byName('knight-tour won')) as unknown as Record<string, any>;
    jump['moves'][0].move.to = 'a2';
    expect(() => assertContractRequest(jump)).toThrow();
    const upper = clone(byName('knight-tour won')) as unknown as Record<string, any>;
    upper['moves'][0].move.to = 'B3';
    expect(() => assertContractRequest(upper)).toThrow();
    const repeat = clone(byName('knight-tour won')) as unknown as Record<string, any>;
    repeat['moves'][1].move.to = 'a1';
    expect(() => assertContractRequest(repeat)).toThrow();
  });

  it('rejects a missing or wrong knight score and a magic square score', () => {
    const noScore = clone(byName('knight-tour stuck')) as unknown as Record<string, any>;
    delete noScore['result'].score;
    expect(() => assertContractRequest(noScore)).toThrow();
    const wrong = clone(byName('knight-tour stuck')) as unknown as Record<string, any>;
    wrong['result'].score += 1;
    expect(() => assertContractRequest(wrong)).toThrow();
    const square = clone(byName('magic-square won')) as unknown as Record<string, any>;
    square['result'].score = 9;
    expect(() => assertContractRequest(square)).toThrow();
  });

  it('rejects a move on a fixed cell and a move after the attempt ended', () => {
    const fixed = clone(byName('magic-square won')) as unknown as Record<string, any>;
    fixed['moves'][0].move.cell = 5;
    expect(() => assertContractRequest(fixed)).toThrow();
    const after = clone(byName('magic-square won')) as unknown as Record<string, any>;
    after['moves'].push({ move: { cell: 0, value: 2 }, serverTime: after['moves'].at(-1).serverTime + 1 });
    expect(() => assertContractRequest(after)).toThrow();
  });

  it('rejects a claimed win that the replay does not reach', () => {
    const r = clone(byName('knight-tour stuck')) as unknown as Record<string, any>;
    r['result'].won = true;
    expect(() => assertContractRequest(r)).toThrow();
  });
});

describe('assertContractRequest for games for two', () => {
  it('replays the two sides of a checkmate together', () => {
    assertDuelPair(byName('chess lost'), byName('chess won'));
  });

  const mutations: [string, string, (r: Record<string, any>) => void][] = [
    ['a seed', 'chess won', (r) => void (r['seed'] = 'x')],
    ['solo mode', 'chess won', (r) => void (r['mode'] = 'solo')],
    ['a ply of the other player', 'chess won', (r) => void (r['moves'][1].move.ply = 2)],
    ['a skipped turn', 'chess won', (r) => void (r['moves'][1].move.ply = 5)],
    ['ply 0 after the start', 'chess lost', (r) => void (r['moves'][0].serverTime += 1)],
    ['a move as players read it', 'chess won', (r) => void (r['moves'][0].move.move = 'e5')],
    ['a mixed checkers path', 'checkers', (r) => void (r['moves'][1].move.move = 'd4xf6-g7')],
    ['a move without ply', 'checkers', (r) => void delete r['moves'][0].move.ply],
    ['wrong timeMs', 'chess won', (r) => void (r['result'].timeMs += 1)],
    ['a won draw', 'chess drawn', (r) => void (r['result'].won = true)],
    ['draw: false', 'chess won', (r) => void (r['result'].draw = false)],
    ['a score', 'checkers', (r) => void (r['result'].score = 1)],
  ];
  for (const [name, fixtureName, mutate] of mutations) {
    it(`rejects: ${name}`, () => {
      const r = clone(byName(fixtureName)) as unknown as Record<string, any>;
      assertContractRequest(r);
      mutate(r);
      expect(() => assertContractRequest(r)).toThrow();
    });
  }

  it('rejects a pair with a gap or with two winners', () => {
    const gap = clone(byName('chess lost'));
    gap.moves.pop();
    expect(() => assertDuelPair(gap, byName('chess won'))).toThrow();
    const both = clone(byName('chess lost'));
    both.result.won = true;
    expect(() => assertDuelPair(both, byName('chess won'))).toThrow();
  });
});
