import { expect } from 'vitest';
import type { AnticheatRequest } from '../src/anticheat/contract';
import type { PublicState } from '../src/shared/protocol';
import { Client, makePersistDir, removeDir, startTestWorker, wait, type TestWorker } from './helpers';

export const PACE_MS = 215;

interface Recorded {
  method: string;
  contentType: string | null;
  body: AnticheatRequest;
}

/** A room worker bound to a fake anticheat; the room worker can be restarted on the same persist dir. */
export class Rig {
  fake!: TestWorker;
  room!: TestWorker;
  readonly open: Client[] = [];
  private readonly dirs = [makePersistDir(), makePersistDir(), makePersistDir()];

  constructor(private readonly options: { duelClockMs?: number; seatGraceMs?: number } = {}) {}

  private startRoom(): Promise<TestWorker> {
    return startTestWorker(this.dirs[1]!, 'wrangler.jsonc', this.dirs[2], this.options);
  }

  async start(): Promise<this> {
    this.fake = await startTestWorker(this.dirs[0]!, 'test/fixtures/anticheat/wrangler.jsonc', this.dirs[2]);
    this.room = await this.startRoom();
    return this;
  }

  async restartRoom(): Promise<void> {
    await this.room.stop();
    this.room = await this.startRoom();
  }

  async stop(): Promise<void> {
    await Promise.all(this.open.map((c) => c.close().catch(() => {})));
    await this.room?.stop();
    await this.fake?.stop();
    this.dirs.forEach(removeDir);
  }

  async join(code: string, name: string, token?: string): Promise<Client> {
    const c = await Client.join(this.room.origin, code, name, token);
    this.open.push(c);
    return c;
  }

  async create(mode?: 'solo' | 'room'): Promise<string> {
    const res = await fetch(`${this.room.origin}/api/rooms`, {
      method: 'POST',
      ...(mode ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode }) } : {}),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { code: string; mode: string };
    expect(body.mode).toBe(mode ?? 'room');
    return body.code;
  }

  async writes(code: string): Promise<number> {
    const res = await fetch(`${this.room.origin}/api/rooms/${code}/writes`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { rowsWritten: number }).rowsWritten;
  }

  private async recorded(): Promise<Recorded[]> {
    return (await (await fetch(`${this.fake.origin}/_requests`)).json()) as Recorded[];
  }

  /** Waits for exactly `n` anticheat requests of the room, checks nothing else arrives and returns them. */
  async requestsFor(code: string, n: number, timeoutMs = 8000): Promise<AnticheatRequest[]> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const mine = (await this.recorded()).filter((r) => r.body.roomId.startsWith(`${code}-`));
      if (mine.length >= n) {
        await wait(250);
        const settled = (await this.recorded()).filter((r) => r.body.roomId.startsWith(`${code}-`));
        expect(settled, 'no extra requests').toHaveLength(n);
        for (const r of settled) {
          expect(r.method).toBe('POST');
          expect(r.contentType).toBe('application/json');
        }
        return settled.map((r) => r.body).sort((x, y) => x.startedAt - y.startedAt);
      }
      if (Date.now() > end) throw new Error(`only ${mine.length} of ${n} requests arrived`);
      await wait(50);
    }
  }
}

export function lastState(c: Client): PublicState {
  for (let i = c.messages.length - 1; i >= 0; i--) {
    const m = c.messages[i]!;
    if (m.t === 'state' || m.t === 'welcome') return m.state;
  }
  throw new Error('no state yet');
}

export async function pick(c: Client, game: PublicState['game']): Promise<PublicState> {
  const p = c.nextState((s) => s.game === game);
  c.send({ t: 'pick', game });
  return p;
}

export async function startAttempt(c: Client): Promise<PublicState> {
  const p = c.nextState((s) => s.trial?.mine != null);
  c.send({ t: 'start' });
  return p;
}

export async function quit(c: Client): Promise<PublicState> {
  const p = c.nextState((s) => s.trial?.attempts.find((x) => x.playerId === c.playerId)?.status === 'quit');
  c.send({ t: 'quit' });
  return p;
}

export function squareBoard(state: PublicState) {
  const mine = state.trial?.mine;
  if (mine?.game !== 'magic-square') throw new Error('not a square board');
  return mine;
}

/** Sends the moves one by one at the socket's pace. */
export async function play(c: Client, moves: unknown[], pace = PACE_MS): Promise<void> {
  for (const move of moves) {
    c.send({ t: 'move', move });
    await wait(pace);
  }
}

/** n accepted moves on a magic square that can never complete it: two free cells overwritten in turn. */
export function overwrites(fixed: number[], n: number, from = 0): { cell: number; value: number }[] {
  const [c0, c1] = [0, 1, 2, 3].filter((c) => !fixed.includes(c)) as [number, number];
  return Array.from({ length: n }, (_, k) => ({ cell: (from + k) % 2 === 0 ? c0 : c1, value: 1 + ((from + k) % 9) }));
}
