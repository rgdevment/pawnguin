import { DurableObject } from 'cloudflare:workers';
import {
  MAX_MESSAGE_BYTES,
  cleanName,
  parseClientMessage,
  type ClientMessage,
  type ErrorReason,
  type PublicState,
  type RejectReason,
  type ServerMessage,
} from '../shared/protocol';
import { reviewAttempt, type AnticheatEnv } from './anticheat';
import { GAME_ID, SEATS, applyMove, initialBoard, parseMove, type BoardState, type RulesVerdict } from './games/three-in-a-row';
import { randomId, randomToken, sha256Hex } from './random';

interface SocketTag {
  playerId: string;
}

interface RoomMeta {
  code: string;
  createdAt: number;
}

interface GameRecord {
  round: number;
  board: BoardState;
  moves: number;
  lastMoveAt: number | null;
}

interface PlayerRow extends Record<string, SqlStorageValue> {
  id: string;
  name: string;
}

const IDLE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_PLAYERS = 64;
const MAX_SOCKETS = 64;
const encoder = new TextEncoder();

export class Room extends DurableObject<Env & AnticheatEnv> {
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env & AnticheatEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        joined_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attempts (
        seq INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        game TEXT NOT NULL,
        round INTEGER NOT NULL,
        payload TEXT NOT NULL,
        rules_ok INTEGER NOT NULL,
        reason TEXT,
        anticheat TEXT NOT NULL,
        anticheat_reason TEXT,
        accepted INTEGER NOT NULL
      );
    `);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async create(code: string): Promise<boolean> {
    if (this.meta()) return false;
    const kv = this.ctx.storage.kv;
    kv.put<RoomMeta>('meta', { code, createdAt: Date.now() });
    kv.put<(string | null)[]>('seats', Array<string | null>(SEATS).fill(null));
    kv.put<GameRecord>('game', newGame(1));
    await this.touch();
    return true;
  }

  exists(): boolean {
    return this.meta() !== undefined;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!this.meta()) return new Response('Room not found', { status: 404 });
    if (this.openSockets().length >= MAX_SOCKETS) return new Response('Room full', { status: 503 });

    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    await this.touch();
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.enqueue(() => this.handle(ws, message));
  }

  override webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
    return this.enqueue(() => this.broadcast());
  }

  override webSocketError(): Promise<void> {
    return this.enqueue(() => this.broadcast());
  }

  override async alarm(): Promise<void> {
    if (this.openSockets().length > 0) {
      await this.touch();
      return;
    }
    await this.ctx.storage.deleteAll();
  }

  private enqueue(task: () => Promise<void> | void): Promise<void> {
    // Moves await the anticheat, so every message runs in order to keep validation and state in step.
    const run = this.queue.then(task).catch((error: unknown) => console.error('room task failed', error));
    this.queue = run;
    return run;
  }

  private async handle(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const size = typeof raw === 'string' ? encoder.encode(raw).byteLength : raw.byteLength;
    if (size > MAX_MESSAGE_BYTES) return this.fail(ws, 'too-large');
    const msg = parseClientMessage(raw);
    if (!msg) return this.fail(ws, 'bad-message');
    if (!this.meta()) return ws.close(4404, 'Room closed');

    if (msg.t === 'hello') {
      await this.hello(ws, msg);
    } else {
      const tag = ws.deserializeAttachment() as SocketTag | null;
      if (!tag) return this.fail(ws, 'hello-first');
      if (msg.t === 'move') await this.move(ws, tag.playerId, msg.move);
      else this.seatAction(ws, tag.playerId, msg.t);
    }
    await this.touch();
  }

  private async hello(ws: WebSocket, msg: Extract<ClientMessage, { t: 'hello' }>): Promise<void> {
    const name = cleanName(msg.name);
    if (!name) return this.fail(ws, 'bad-name');
    const sql = this.ctx.storage.sql;

    const current = ws.deserializeAttachment() as SocketTag | null;
    let player: PlayerRow | undefined;
    let token = msg.token;
    if (current) {
      player = sql.exec<PlayerRow>('SELECT id, name FROM players WHERE id = ?', current.playerId).toArray()[0];
    } else if (token) {
      const hash = await sha256Hex(token);
      player = sql.exec<PlayerRow>('SELECT id, name FROM players WHERE token_hash = ?', hash).toArray()[0];
    }

    if (player) {
      sql.exec('UPDATE players SET name = ? WHERE id = ?', name, player.id);
    } else {
      const count = sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM players').one().n;
      if (count >= MAX_PLAYERS) return this.fail(ws, 'room-full');
      token = randomToken();
      player = { id: randomId(), name };
      sql.exec(
        'INSERT INTO players (id, token_hash, name, joined_at) VALUES (?, ?, ?, ?)',
        player.id,
        await sha256Hex(token),
        name,
        Date.now(),
      );
    }

    ws.serializeAttachment({ playerId: player.id } satisfies SocketTag);
    this.send(ws, { t: 'welcome', you: { id: player.id, name }, token: current ? '' : (token ?? ''), state: this.publicState() });
    this.broadcast(ws);
  }

  private seatAction(ws: WebSocket, playerId: string, action: 'sit' | 'stand' | 'reset'): void {
    const kv = this.ctx.storage.kv;
    const seats = this.seats();
    const seat = seats.indexOf(playerId);

    if (action === 'sit') {
      if (seat >= 0) return this.broadcast();
      const free = seats.indexOf(null);
      if (free < 0) return this.reject(ws, 'no-free-seat');
      seats[free] = playerId;
      kv.put('seats', seats);
    } else if (action === 'stand') {
      if (seat < 0) return this.reject(ws, 'not-seated');
      seats[seat] = null;
      kv.put('seats', seats);
    } else {
      if (seat < 0) return this.reject(ws, 'not-seated');
      kv.put<GameRecord>('game', newGame(this.game().round + 1));
    }
    this.broadcast();
  }

  private async move(ws: WebSocket, playerId: string, rawMove: unknown): Promise<void> {
    const meta = this.meta();
    if (!meta) return;
    const game = this.game();
    const seat = this.seats().indexOf(playerId);
    const move = parseMove(rawMove);
    const at = Date.now();
    const seq = this.lastSeq() + 1;

    let rules: RulesVerdict;
    if (seat < 0) rules = { ok: false, reason: 'not-seated' };
    else if (!move) rules = { ok: false, reason: 'bad-move' };
    else rules = applyMove(game.board, seat, move);

    const review = await reviewAttempt(this.env, {
      room: meta.code,
      seq,
      game: GAME_ID,
      round: game.round,
      playerId,
      move: rawMove,
      at,
      rules: rules.ok ? { ok: true } : { ok: false, reason: rules.reason },
    });
    const accepted = rules.ok && review.verdict.allow;
    const reason: RejectReason | null = !rules.ok ? rules.reason : review.verdict.allow ? null : 'denied';

    this.ctx.storage.sql.exec(
      `INSERT INTO attempts (seq, at, player_id, game, round, payload, rules_ok, reason, anticheat, anticheat_reason, accepted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      seq,
      at,
      playerId,
      GAME_ID,
      game.round,
      JSON.stringify(rawMove ?? null),
      rules.ok ? 1 : 0,
      reason,
      review.source,
      review.verdict.allow ? null : review.verdict.reason,
      accepted ? 1 : 0,
    );

    if (!rules.ok || !accepted) return this.reject(ws, reason ?? 'denied');
    this.ctx.storage.kv.put<GameRecord>('game', {
      round: game.round,
      board: rules.state,
      moves: game.moves + 1,
      lastMoveAt: at,
    });
    this.broadcast();
  }

  private publicState(): PublicState {
    const meta = this.meta();
    const game = this.game();
    const online = new Set(
      this.openSockets()
        .map((ws) => (ws.deserializeAttachment() as SocketTag | null)?.playerId)
        .filter((id): id is string => typeof id === 'string'),
    );
    const players = this.ctx.storage.sql
      .exec<PlayerRow>('SELECT id, name FROM players ORDER BY joined_at, id')
      .toArray()
      .map((p) => ({ id: p.id, name: p.name, online: online.has(p.id) }));
    return {
      code: meta?.code ?? '',
      players,
      seats: this.seats(),
      board: {
        round: game.round,
        cells: game.board.cells,
        turn: game.board.turn,
        outcome: game.board.outcome,
        moves: game.moves,
        lastMoveAt: game.lastMoveAt,
      },
    };
  }

  private broadcast(except?: WebSocket): void {
    const message: ServerMessage = { t: 'state', state: this.publicState() };
    for (const ws of this.openSockets()) {
      if (ws !== except && ws.deserializeAttachment()) this.send(ws, message);
    }
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket closed while we were sending; its close handler updates the room.
    }
  }

  private fail(ws: WebSocket, reason: ErrorReason): void {
    this.send(ws, { t: 'error', reason });
  }

  private reject(ws: WebSocket, reason: RejectReason): void {
    this.send(ws, { t: 'rejected', reason });
  }

  private meta(): RoomMeta | undefined {
    return this.ctx.storage.kv.get<RoomMeta>('meta');
  }

  private seats(): (string | null)[] {
    return this.ctx.storage.kv.get<(string | null)[]>('seats') ?? Array<string | null>(SEATS).fill(null);
  }

  private game(): GameRecord {
    return this.ctx.storage.kv.get<GameRecord>('game') ?? newGame(1);
  }

  private lastSeq(): number {
    return this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM attempts').one().seq ?? 0;
  }

  private async touch(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + IDLE_TTL_MS);
  }
}

function newGame(round: number): GameRecord {
  return { round, board: initialBoard(), moves: 0, lastMoveAt: null };
}
