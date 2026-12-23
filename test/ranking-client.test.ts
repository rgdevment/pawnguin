import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedHandle, confirmRecovery, currentHandle, rankedConfig, startRecovery } from '../src/client/account';
import { rankedStatus } from '../src/client/ranked-attempt';
import { localMarks, restoreLocalMark, saveLocalMark } from '../src/client/local-marks';

let stored: Map<string, string>;
let full: boolean;

beforeEach(() => {
  stored = new Map();
  full = false;
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error('quota');
      stored.set(key, value);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const mark = (timeMs: number) => ({ won: true, score: null, timeMs });

describe('local marks', () => {
  it('keeps only a better mark, stamped with its time', () => {
    expect(saveLocalMark('magic-square-3', mark(500))).toBe(true);
    expect(saveLocalMark('magic-square-3', mark(500))).toBe(false);
    expect(saveLocalMark('magic-square-3', mark(900))).toBe(false);
    expect(localMarks()['magic-square-3']).toEqual({ ...mark(500), at: expect.any(Number) });
  });

  it('restores the previous mark as it was, or removes the board when there was none', () => {
    saveLocalMark('knight-tour-5', mark(900));
    saveLocalMark('magic-square-3', mark(100));
    const before = localMarks()['knight-tour-5']!;
    saveLocalMark('knight-tour-5', mark(500));
    restoreLocalMark('knight-tour-5', before);
    expect(localMarks()['knight-tour-5']).toEqual(before);
    restoreLocalMark('knight-tour-5', undefined);
    expect(Object.keys(localMarks())).toEqual(['magic-square-3']);
  });

  it('a full storage saves nothing and does not throw', () => {
    saveLocalMark('knight-tour-5', mark(900));
    const before = localMarks();
    full = true;
    expect(saveLocalMark('knight-tour-5', mark(500))).toBe(false);
    expect(() => restoreLocalMark('knight-tour-5', undefined)).not.toThrow();
    expect(localMarks()).toEqual(before);
  });
});

describe('account answers through a network failure', () => {
  const online = (body: unknown) => vi.stubGlobal('fetch', async () => Response.json(body));
  const offline = () =>
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });

  it('keeps the known handle and drops it only when the server says so', async () => {
    online({ handle: 'ann' });
    expect(await currentHandle()).toBe('ann');
    offline();
    expect(await currentHandle()).toBe('ann');
    online({ handle: null });
    expect(await currentHandle()).toBeNull();
    expect(cachedHandle()).toBeNull();
  });

  it('asks for the ranked config again after a failure', async () => {
    offline();
    expect(await rankedConfig()).toBeNull();
    online({ siteKey: 'k', boards: [] });
    expect(await rankedConfig()).toEqual({ siteKey: 'k', boards: [] });
  });
});

describe('the known handle through a recovery', () => {
  const answers = (body: unknown, status = 200) => vi.stubGlobal('fetch', async () => Response.json(body, { status }));

  beforeEach(async () => {
    answers({ handle: 'ann' });
    await currentHandle();
  });

  it('startRecovery leaves it as it was', async () => {
    answers({ handle: 'bob', recoveryCode: 'code', proof: 'proof' });
    expect((await startRecovery('bob', 'old')).ok).toBe(true);
    expect(cachedHandle()).toBe('ann');
  });

  it('confirmRecovery sets it only when the server answers ok', async () => {
    answers({ error: 'code-changed' }, 409);
    expect((await confirmRecovery('proof')).ok).toBe(false);
    expect(cachedHandle()).toBe('ann');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    expect((await confirmRecovery('proof')).ok).toBe(false);
    expect(cachedHandle()).toBe('ann');
    answers({ handle: 'bob' });
    expect((await confirmRecovery('proof')).ok).toBe(true);
    expect(cachedHandle()).toBe('bob');
  });
});

describe('the ranking status of a finished attempt', () => {
  const records = (over: object) => ({ personal: null, public: null, rank: null, inReview: false, pendingAt: null, pendingAttemptId: null, ...over });
  const pub = (attemptId: string | null) => ({ won: true, score: null, timeMs: 900, at: 1, state: 'ok', attemptId });
  const answers = (over: object) => vi.stubGlobal('fetch', async () => Response.json(records(over)));

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  async function status(over: object) {
    answers(over);
    const result = rankedStatus('knight-tour-5', 3, 'me');
    await vi.runAllTimersAsync();
    return result;
  }

  it('is ranked only when the public mark is this attempt', async () => {
    expect(await status({ public: pub('R-1.3.me'), rank: 2 })).toMatchObject({ kind: 'ranked', rank: 2 });
    for (const other of ['R-1.4.me', 'R-1.13.me', 'R-1.3.you', null]) {
      expect(await status({ public: pub(other), rank: 1 }), String(other)).toMatchObject({ kind: 'unchanged', mark: { timeMs: 900 } });
    }
  });

  it('is in review when this attempt is pending or its public mark is hidden', async () => {
    expect(await status({ public: pub('R-1.2.me'), rank: 1, inReview: true, pendingAt: 5, pendingAttemptId: 'R-1.3.me' })).toEqual({ kind: 'review' });
    expect(await status({ public: pub('R-1.3.me'), inReview: true })).toEqual({ kind: 'review' });
    expect(await status({ inReview: true, pendingAt: 5, pendingAttemptId: 'R-1.2.me' })).toEqual({ kind: 'unchanged', mark: null });
  });

  it('waits for the verdict', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', async () => Response.json(records(++calls < 3 ? {} : { public: pub('R-1.3.me'), rank: 1 })));
    const result = rankedStatus('knight-tour-5', 3, 'me');
    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ kind: 'ranked', rank: 1 });
    expect(calls).toBe(3);
  });
});
