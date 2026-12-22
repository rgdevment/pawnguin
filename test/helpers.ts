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
  options: { productionLimits?: boolean; seatGraceMs?: number; debugReviews?: boolean; duelClockMs?: number } = {},
): Promise<TestWorker> {
  const port = await freePort();
  const inspectorPort = await freePort();
  const worker = await startWorker({
    config,
    // The config's build command would rebuild the client on every start; global setup already did it.
    build: { command: '' } as never,
    // Tests share one IP, so the rate limiters are lifted unless a test asks for the production values.
    // The seat grace is shortened so takeover tests do not wait 30 s.
    ...(config !== 'wrangler.jsonc'
      ? {}
      : {
          bindings: {
            SEAT_GRACE_MS: { type: 'plain_text', value: String(options.seatGraceMs ?? 300) },
            ...(options.duelClockMs === undefined ? {} : { DUEL_CLOCK_MS: { type: 'plain_text', value: String(options.duelClockMs) } }),
            ...(options.debugReviews === false ? {} : { DEBUG_REVIEWS: { type: 'plain_text', value: '1' } }),
            ...(options.productionLimits
              ? {}
              : {
                  CREATE_LIMITER: { type: 'ratelimit', namespace_id: '1001', simple: { limit: 1_000_000, period: 60 } },
                  LOOKUP_LIMITER: { type: 'ratelimit', namespace_id: '1002', simple: { limit: 1_000_000, period: 60 } },
                }),
          },
        }),
    dev: { server: { hostname: '127.0.0.1', port }, inspector: { port: inspectorPort }, persist, registry, logLevel: process.env.TEST_WORKER_LOGS ? 'debug' : 'error' } as never,
  });
  await worker.ready;
  const origin = (await worker.url).origin;
  return { worker, origin, persist, stop: () => worker.dispose() };
}

export async function rateLimitWindow(budgetMs: number): Promise<number> {
  // Miniflare resets its counters on each wall-clock minute, so a burst must not cross one.
  const left = 60_000 - (Date.now() % 60_000);
  if (left < budgetMs) await wait(left + 500);
  return (Math.floor(Date.now() / 60_000) + 1) * 60_000;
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
  closeCode: number | null = null;
  token = '';
  private waiters: { match: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[] = [];
  private constructor(readonly ws: WebSocket) {
    ws.addEventListener('close', (ev) => void (this.closeCode = ev.code));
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


/**
 * Opens a socket with node:http so the server's close frame can be read directly: Node's global
 * WebSocket only reports a close once the TCP connection ends, which the local dev proxy delays.
 * Optionally sends one masked text frame first. Resolves with the text frames seen and the close code.
 */
export async function rawSocket(origin: string, path: string, send?: string): Promise<{ texts: string[]; closeCode: number | null }> {
  const { request } = await import('node:http');
  const { randomBytes } = await import('node:crypto');
  const url = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = request({
      host: url.hostname,
      port: url.port,
      path,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'),
      },
    });
    const texts: string[] = [];
    const timer = setTimeout(() => {
      req.destroy();
      reject(new Error(`no close frame; texts=${JSON.stringify(texts)}`));
    }, 5000);
    req.on('error', reject);
    req.on('response', (res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
    req.on('upgrade', (_res, socket, head) => {
      let buf = head;
      const finish = (closeCode: number | null) => {
        clearTimeout(timer);
        socket.destroy();
        resolve({ texts, closeCode });
      };
      const parse = () => {
        while (buf.length >= 2) {
          const opcode = buf[0]! & 0x0f;
          let len = buf[1]! & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          }
          if (buf.length < offset + len) return;
          const payload = buf.subarray(offset, offset + len);
          buf = buf.subarray(offset + len);
          if (opcode === 1) texts.push(payload.toString('utf8'));
          if (opcode === 8) return finish(payload.length >= 2 ? payload.readUInt16BE(0) : 1005);
        }
      };
      socket.on('data', (d: Buffer) => {
        buf = Buffer.concat([buf, d]);
        parse();
      });
      socket.on('close', () => finish(null));
      if (send !== undefined) {
        const body = Buffer.from(send);
        const mask = randomBytes(4);
        const header = body.length < 126 ? Buffer.from([0x81, 0x80 | body.length]) : Buffer.from([0x81, 0x80 | 126, body.length >> 8, body.length & 0xff]);
        socket.write(Buffer.concat([header, mask, Buffer.from(body.map((b, i) => b ^ mask[i % 4]!))]));
      }
      parse();
    });
    req.end();
  });
}
