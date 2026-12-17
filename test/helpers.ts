import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unstable_startWorker as startWorker } from 'wrangler';
import type { PublicState, ServerMessage } from '../src/shared/protocol';

export interface TestWorker {
  worker: Awaited<ReturnType<typeof startWorker>>;
  origin: string;
  persist: string;
  stop(): Promise<void>;
}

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

export function makePersistDir(): string {
  return mkdtempSync(join(tmpdir(), 'pawnguin-test-'));
}

export async function startTestWorker(
  persist: string,
  config = 'wrangler.jsonc', registry = join(persist, 'registry'),
  options: { productionLimits?: boolean } = {},
): Promise<TestWorker> {
  const port = await freePort();
  const inspectorPort = await freePort();
  const worker = await startWorker({
    config,
    // The config's build command would rebuild the client on every start; global setup already did it.
    build: { command: '' } as never,
    // Tests share one IP, so the rate limiters are lifted unless a test asks for the production values.
    ...(options.productionLimits || config !== 'wrangler.jsonc'
      ? {}
      : {
          bindings: {
            CREATE_LIMITER: { type: 'ratelimit', namespace_id: '1001', simple: { limit: 1_000_000, period: 60 } },
            LOOKUP_LIMITER: { type: 'ratelimit', namespace_id: '1002', simple: { limit: 1_000_000, period: 60 } },
          },
        }),
    dev: { server: { hostname: '127.0.0.1', port }, inspector: { port: inspectorPort }, persist, registry, logLevel: process.env.TEST_WORKER_LOGS ? 'debug' : 'error' } as never,
  });
  await worker.ready;
  const origin = (await worker.url).origin;
  return { worker, origin, persist, stop: () => worker.dispose() };
}

export function removeDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export async function createRoom(origin: string): Promise<string> {
  const res = await fetch(`${origin}/api/rooms`, { method: 'POST' });
  if (res.status !== 201) throw new Error(`create failed: ${res.status}`);
  return ((await res.json()) as { code: string }).code;
}

export class Client {
  readonly messages: ServerMessage[] = [];
  playerId = '';
  token = '';
  private waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as ServerMessage;
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => {
        if (!w.match(msg)) return true;
        w.resolve(msg);
        return false;
      });
    });
  }

  static async open(origin: string, code: string): Promise<Client> {
    const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/api/rooms/${code}/ws`);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('socket failed to open')), { once: true });
    });
    return new Client(ws);
  }

  static async join(origin: string, code: string, name: string, token?: string): Promise<Client> {
    const c = await Client.open(origin, code);
    c.send(token ? { t: 'hello', name, token } : { t: 'hello', name });
    const welcome = await c.next((m) => m.t === 'welcome');
    if (welcome.t !== 'welcome') throw new Error('unreachable');
    c.playerId = welcome.you.id;
    c.token = welcome.token;
    return c;
  }

  send(msg: unknown): void {
    this.ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  }

  /** Resolves with the next message (from now on) that matches. */
  next(match: (m: ServerMessage) => boolean, timeoutMs = 5000): Promise<ServerMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out; got ${JSON.stringify(this.messages.slice(-3))}`)), timeoutMs);
      this.waiters.push({
        match,
        resolve: (m) => {
          clearTimeout(timer);
          resolve(m);
        },
      });
    });
  }

  async nextState(match: (s: PublicState) => boolean = () => true): Promise<PublicState> {
    const m = await this.next((x) => x.t === 'state' && match(x.state));
    if (m.t !== 'state') throw new Error('unreachable');
    return m.state;
  }

  /** Round trip through the room's ordered queue: after this, everything sent earlier was handled. */
  async sync(): Promise<void> {
    const probe = `{"t":"probe-${Math.random()}"}`;
    this.send(probe);
    await this.next((m) => m.t === 'error' && m.reason === 'bad-message');
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    const closed = new Promise<void>((resolve) => {
      this.ws.addEventListener('close', () => resolve(), { once: true });
      // A peer that never completes the close handshake must not hang the suite.
      setTimeout(resolve, 2000).unref();
    });
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close(1000);
    await closed;
  }
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
