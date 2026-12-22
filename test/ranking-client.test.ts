import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedHandle, currentHandle, rankedConfig } from '../src/client/account';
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
