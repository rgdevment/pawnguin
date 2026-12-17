import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { saveToken, savedToken } from './storage';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'gone' | 'full' | 'closed';

export interface ConnectionEvents {
  status(status: ConnectionStatus): void;
  message(message: ServerMessage): void;
}

const PING_MS = 25_000;
const CLOSE_ROOM_FULL = 4403;
const MAX_BACKOFF_MS = 8_000;

export class RoomConnection {
  private ws: WebSocket | null = null;
  private attempts = 0;
  private stopped = false;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private readonly onVisible = () => {
    const state = this.ws?.readyState;
    if (document.visibilityState === 'visible' && (state === undefined || state >= WebSocket.CLOSING)) this.reconnectNow();
  };

  constructor(
    private readonly code: string,
    private readonly name: string,
    private readonly events: ConnectionEvents,
  ) {}

  start(): void {
    document.addEventListener('visibilitychange', this.onVisible);
    window.addEventListener('online', this.onVisible);
    this.open();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    window.removeEventListener('online', this.onVisible);
    this.ws?.close(1000);
    this.events.status('closed');
  }

  send(message: ClientMessage): boolean {
    if (!this.isOpen()) return false;
    this.ws?.send(JSON.stringify(message));
    return true;
  }

  private isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private open(): void {
    if (this.stopped) return;
    this.events.status(this.attempts === 0 ? 'connecting' : 'reconnecting');
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${scheme}//${location.host}/api/rooms/${this.code}/ws`);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.attempts = 0;
      const token = savedToken(this.code);
      ws.send(JSON.stringify(token ? { t: 'hello', name: this.name, token } : { t: 'hello', name: this.name }));
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.isOpen() && ws.send('{"t":"ping"}'), PING_MS);
    });

    ws.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || event.data === '{"t":"pong"}') return;
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        return;
      }
      if (message.t === 'welcome') {
        if (message.token) saveToken(this.code, message.token);
        this.events.status('live');
      }
      this.events.message(message);
    });

    ws.addEventListener('close', (event) => {
      if (this.ws !== ws) return;
      clearInterval(this.pingTimer);
      if (this.stopped) return;
      if (event.code === CLOSE_ROOM_FULL) {
        this.stopped = true;
        this.events.status('full');
        return;
      }
      this.events.status('reconnecting');
      const delay = Math.min(MAX_BACKOFF_MS, 500 * 2 ** this.attempts);
      this.attempts++;
      this.retryTimer = setTimeout(() => void this.retry(), delay);
    });
  }

  private async retry(): Promise<void> {
    if (this.attempts >= 2 && !(await roomExists(this.code))) {
      this.stopped = true;
      this.events.status('gone');
      return;
    }
    this.open();
  }

  private reconnectNow(): void {
    clearTimeout(this.retryTimer);
    const stale = this.ws;
    this.ws = null;
    stale?.close();
    this.open();
  }
}

export async function roomExists(code: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/rooms/${code}`, { cache: 'no-store' });
    return res.status !== 404;
  } catch {
    return true;
  }
}
