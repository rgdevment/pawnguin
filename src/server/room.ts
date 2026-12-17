import { DurableObject } from 'cloudflare:workers';
import {
  MAX_MESSAGE_BYTES,
  THREE_IN_A_ROW_ID,
  cleanName,
  parseClientMessage,
  type AttemptStatus,
  type ClientMessage,
  type ErrorReason,
  type GameId,
  type PublicAttempt,
  type PublicState,
  type PublicTrial,
  type RejectReason,
  type ServerMessage,
} from '../shared/protocol';
import {
  applyTrialMove,
  isTrialGame,
  newTrialBoard,
  trialEnd,
  trialProgress,
  trialScore,
  type TrialBoard,
  type TrialGameId,
} from '../shared/games/trials';
import type { AnticheatMove, AnticheatResult } from '../anticheat/contract';
import { checkAttempt, type AnticheatEnv } from './anticheat';
import { GAME_ID, SEATS, applyMove, initialBoard, parseMove, type BoardState, type RulesVerdict } from './games/three-in-a-row';
import { randomTrialSeed } from './games/seeds';
import { randomId, randomToken, sha256Hex } from './random';

interface SocketTag {
  playerId: string;
}

interface RoomMeta {
  id: string;
  code: string;
  createdAt: number;
}

interface GameRecord {
  round: number;
  gameId: GameId;
  seed: string | null;
  board: BoardState;
  moves: number;
  startedAt: number;
  lastMoveAt: number | null;
}

interface MoveRow extends Record<string, SqlStorageValue> {
  player_id: string;
  seat: number;
  payload: string;
  at: number;
  client_time: number | null;
}

interface PlayerRow extends Record<string, SqlStorageValue> {
  id: string;
  name: string;
}

interface AttemptRow extends Record<string, SqlStorageValue> {
  round: number;
  player_id: string;
  game: string;
  seed: string;
  started_at: number;
  ended_at: number | null;
  last_move_at: number | null;
  status: string;
  moves: number;
  board: string;
}

export interface ReviewRow extends Record<string, SqlStorageValue> {
  attempt_id: string;
  player_id: string;
  round: number;
  verdict: string;
  reasons: string;
  source: string;
  at: number;
}

interface Snapshot {
  state: PublicState;
  boards: Map<string, TrialBoard>;
}

const IDLE_TTL_MS = 24 * 60 * 60 * 1000;
const ALARM_SLACK_MS = 60 * 60 * 1000;
const DEFAULT_SEAT_GRACE_MS = 30_000;
const CLOSE_ROOM_FULL = 4403;
const MAX_PLAYERS = 64;
const MAX_SOCKETS = 64;
const MAX_ATTEMPT_MOVES = 400;
const NO_SEAT = -1;
const BURST_MESSAGES = 20;
const MESSAGES_PER_SECOND = 5;
const encoder = new TextEncoder();

interface Bucket {
  warned: boolean;
  tokens: number;
  at: number;
}

export class Room extends DurableObject<Env & AnticheatEnv> {
  private queue: Promise<void> = Promise.resolve();
  private readonly buckets = new WeakMap<WebSocket, Bucket>();
  private alarmAt = 0;

  constructor(ctx: DurableObjectState, env: Env & AnticheatEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        joined_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS moves (
        seq INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        client_time INTEGER,
        player_id TEXT NOT NULL,
        seat INTEGER NOT NULL,
        game TEXT NOT NULL,
        round INTEGER NOT NULL,
        payload TEXT NOT NULL,
        accepted INTEGER NOT NULL,
        reason TEXT
      );
      CREATE TABLE IF NOT EXISTS reviews (
        attempt_id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        round INTEGER NOT NULL,
        verdict TEXT NOT NULL,
        reasons TEXT NOT NULL,
        source TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attempts (
        round INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        game TEXT NOT NULL,
        seed TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        last_move_at INTEGER,
        status TEXT NOT NULL,
        moves INTEGER NOT NULL,
        board TEXT NOT NULL,
        PRIMARY KEY (round, player_id)
      );
    `);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async create(code: string): Promise<boolean> {
    if (this.meta()) return false;
    const kv = this.ctx.storage.kv;
    kv.put<RoomMeta>('meta', { id: `${code}-${randomId()}`, code, createdAt: Date.now() });
    kv.put<(string | null)[]>('seats', Array<string | null>(SEATS).fill(null));
    kv.put<GameRecord>('game', newGame(1, THREE_IN_A_ROW_ID));
    await this.touch();
    return true;
  }

  exists(): boolean {
    return this.meta() !== undefined;
  }

  reviews(): ReviewRow[] {
    return this.ctx.storage.sql.exec<ReviewRow>('SELECT * FROM reviews ORDER BY at').toArray();
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!this.meta()) return new Response('Room not found', { status: 404 });
    const full = this.openSockets().length >= MAX_SOCKETS;

    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    if (full) this.refuseFull(server);
    await this.touch();
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (!this.allow(ws)) return Promise.resolve();
    return this.enqueue(() => this.handle(ws, message));
  }

  override webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
    const tag = ws.deserializeAttachment() as SocketTag | null;
    return this.enqueue(() => {
      if (tag) this.markAway(tag.playerId);
      this.broadcast();
    });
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

  private allow(ws: WebSocket): boolean {
    const now = Date.now();
    const bucket = this.buckets.get(ws) ?? { warned: false, tokens: BURST_MESSAGES, at: now };
    bucket.tokens = Math.min(BURST_MESSAGES, bucket.tokens + ((now - bucket.at) / 1000) * MESSAGES_PER_SECOND);
    bucket.at = now;
    this.buckets.set(ws, bucket);
    if (bucket.tokens < 1) {
      if (!bucket.warned) this.fail(ws, 'rate-limited');
      bucket.warned = true;
      return false;
    }
    bucket.tokens -= 1;
    bucket.warned = false;
    return true;
  }

  private enqueue(task: () => Promise<void> | void): Promise<void> {
    // Hashing a token yields to other events, so messages run one at a time to keep state in step.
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
      if (msg.t === 'move') this.move(ws, tag.playerId, msg.move, msg.clientTime);
      else if (msg.t === 'pick') this.pick(ws, tag.playerId, msg.game);
      else if (msg.t === 'start') this.startAttempt(ws, tag.playerId);
      else if (msg.t === 'quit') this.quitAttempt(ws, tag.playerId);
      else if (msg.t === 'reset') this.reset(ws, tag.playerId);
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
      if (this.playerCount() >= MAX_PLAYERS) this.pruneAbsentPlayers();
      if (this.playerCount() >= MAX_PLAYERS) return this.refuseFull(ws);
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
    this.clearAway(player.id);
    const snapshot = this.snapshot();
    this.send(ws, { t: 'welcome', you: { id: player.id, name }, token: current ? '' : (token ?? ''), state: stateFor(snapshot, player.id) });
    this.broadcast(ws, snapshot);
  }

  private seatAction(ws: WebSocket, playerId: string, action: 'sit' | 'stand'): void {
    const kv = this.ctx.storage.kv;
    const seats = this.seats();
    const seat = seats.indexOf(playerId);

    if (action === 'sit') {
      if (seat >= 0) return this.broadcast();
      const online = this.onlinePlayers();
      const free = seats.findIndex((owner) => owner === null || !online.has(owner));
      if (free < 0) return this.reject(ws, 'no-free-seat');
      const owner = seats[free];
      if (owner && !this.awayLongEnough(owner)) return this.reject(ws, 'seat-held');
      seats[free] = playerId;
      kv.put('seats', seats);
      const game = this.game();
      if (game.gameId === THREE_IN_A_ROW_ID && game.moves === 0 && !seats.includes(null)) {
        kv.put<GameRecord>('game', { ...game, startedAt: Date.now() });
      }
    } else {
      if (seat < 0) return this.reject(ws, 'not-seated');
      seats[seat] = null;
      kv.put('seats', seats);
    }
    this.broadcast();
  }

  private reset(ws: WebSocket, playerId: string): void {
    const game = this.game();
    if (isTrialGame(game.gameId)) return this.pick(ws, playerId, game.gameId);
    if (!this.seats().includes(playerId)) return this.reject(ws, 'not-seated');
    if (this.roundBusy(game)) return this.reject(ws, 'game-in-progress');
    this.ctx.storage.kv.put<GameRecord>('game', newGame(game.round + 1, THREE_IN_A_ROW_ID));
    this.broadcast();
  }

  private pick(ws: WebSocket, playerId: string, gameId: GameId): void {
    if (this.hostId() !== playerId) return this.reject(ws, 'not-host');
    const game = this.game();
    if (this.roundBusy(game)) return this.reject(ws, 'game-in-progress');
    this.closeAbandonedAttempts(game.round);
    this.ctx.storage.kv.put<GameRecord>('game', newGame(game.round + 1, gameId));
    this.broadcast();
  }

  private roundBusy(game: GameRecord): boolean {
    if (!isTrialGame(game.gameId)) return game.moves > 0 && !game.board.outcome;
    const online = this.onlinePlayers();
    return this.attempts(game.round).some((a) => a.status === 'playing' && online.has(a.player_id));
  }

  private closeAbandonedAttempts(round: number): void {
    const meta = this.meta();
    for (const attempt of this.attempts(round)) {
      if (attempt.status !== 'playing') continue;
      const ended = this.endAttempt(attempt, 'quit', Date.now());
      if (meta) this.ctx.waitUntil(this.reviewAttempt(meta, ended));
    }
  }

  private startAttempt(ws: WebSocket, playerId: string): void {
    const game = this.game();
    if (!isTrialGame(game.gameId) || !game.seed) return this.reject(ws, 'bad-move');
    if (this.attempt(game.round, playerId)) return this.reject(ws, 'already-played');
    const board = newTrialBoard(game.gameId, game.seed);
    if (!board) return this.reject(ws, 'bad-move');
    this.ctx.storage.sql.exec(
      `INSERT INTO attempts (round, player_id, game, seed, started_at, ended_at, last_move_at, status, moves, board)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, 'playing', 0, ?)`,
      game.round,
      playerId,
      game.gameId,
      game.seed,
      Date.now(),
      JSON.stringify(board),
    );
    this.broadcast();
  }

  private quitAttempt(ws: WebSocket, playerId: string): void {
    const meta = this.meta();
    const attempt = this.attempt(this.game().round, playerId);
    if (!meta || !attempt) return this.reject(ws, 'no-attempt');
    if (attempt.status !== 'playing') return this.reject(ws, 'game-over');
    const ended = this.endAttempt(attempt, 'quit', Date.now());
    this.broadcast();
    this.ctx.waitUntil(this.reviewAttempt(meta, ended));
  }

  private endAttempt(attempt: AttemptRow, status: Exclude<AttemptStatus, 'playing'>, at: number): AttemptRow {
    this.ctx.storage.sql.exec(
      'UPDATE attempts SET status = ?, ended_at = ? WHERE round = ? AND player_id = ?',
      status,
      at,
      attempt.round,
      attempt.player_id,
    );
    return { ...attempt, status, ended_at: at };
  }

  private move(ws: WebSocket, playerId: string, rawMove: unknown, clientTime: number | undefined): void {
    const meta = this.meta();
    if (!meta) return;
    const game = this.game();
    if (isTrialGame(game.gameId)) return this.trialMove(ws, meta, game.round, game.gameId, playerId, rawMove, clientTime);
    const seat = this.seats().indexOf(playerId);
    const move = parseMove(rawMove);
    const at = Date.now();

    let rules: RulesVerdict;
    if (seat < 0) rules = { ok: false, reason: 'not-seated' };
    else if (this.seats().includes(null)) rules = { ok: false, reason: 'waiting-for-players' };
    else if (!move) rules = { ok: false, reason: 'bad-move' };
    else rules = applyMove(game.board, seat, move);

    this.recordMove(at, clientTime, playerId, seat, GAME_ID, game.round, rules.ok ? move : rawMove, rules.ok ? null : rules.reason);
    if (!rules.ok) return this.reject(ws, rules.reason);

    const next: GameRecord = { ...game, board: rules.state, moves: game.moves + 1, lastMoveAt: at };
    this.ctx.storage.kv.put<GameRecord>('game', next);
    this.broadcast();
    if (next.board.outcome) this.ctx.waitUntil(this.reviewRound(meta, next));
  }

  private trialMove(
    ws: WebSocket,
    meta: RoomMeta,
    round: number,
    gameId: TrialGameId,
    playerId: string,
    rawMove: unknown,
    clientTime: number | undefined,
  ): void {
    const attempt = this.attempt(round, playerId);
    const at = Date.now();
    let reason: RejectReason | null = null;
    let verdict: ReturnType<typeof applyTrialMove> | null = null;
    if (!attempt) reason = 'no-attempt';
    else if (attempt.status !== 'playing') reason = 'game-over';
    else if (attempt.moves >= MAX_ATTEMPT_MOVES) reason = 'move-limit';
    else {
      verdict = applyTrialMove(JSON.parse(attempt.board) as TrialBoard, rawMove);
      if (!verdict.ok) reason = verdict.reason;
    }
    const accepted = verdict?.ok ? verdict : null;

    this.recordMove(at, clientTime, playerId, NO_SEAT, gameId, round, accepted ? accepted.move : rawMove, reason);
    if (!attempt || !accepted) return this.reject(ws, reason ?? 'bad-move');

    this.ctx.storage.sql.exec(
      'UPDATE attempts SET board = ?, moves = moves + 1, last_move_at = ? WHERE round = ? AND player_id = ?',
      JSON.stringify(accepted.board),
      at,
      round,
      playerId,
    );
    const updated: AttemptRow = { ...attempt, board: JSON.stringify(accepted.board), moves: attempt.moves + 1, last_move_at: at };
    const end = trialEnd(accepted.board);
    const ended = end ? this.endAttempt(updated, end, at) : null;
    this.broadcast();
    if (ended) this.ctx.waitUntil(this.reviewAttempt(meta, ended));
  }

  private recordMove(
    at: number,
    clientTime: number | undefined,
    playerId: string,
    seat: number,
    gameId: GameId,
    round: number,
    payload: unknown,
    reason: RejectReason | null,
  ): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO moves (seq, at, client_time, player_id, seat, game, round, payload, accepted, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      this.lastSeq() + 1,
      at,
      clientTime ?? null,
      playerId,
      seat,
      gameId,
      round,
      JSON.stringify(payload ?? null),
      reason === null ? 1 : 0,
      reason,
    );
  }

  private async reviewAttempt(meta: RoomMeta, attempt: AttemptRow): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<MoveRow>(
        'SELECT player_id, seat, payload, at, client_time FROM moves WHERE round = ? AND player_id = ? AND accepted = 1 ORDER BY seq',
        attempt.round,
        attempt.player_id,
      )
      .toArray();
    const board = JSON.parse(attempt.board) as TrialBoard;
    const result: AnticheatResult = { won: attempt.status === 'won', timeMs: (rows.at(-1)?.at ?? attempt.started_at) - attempt.started_at };
    const score = trialScore(board);
    if (score !== undefined) result.score = score;
    const attemptId = `${meta.id}.${attempt.round}.${attempt.player_id}`;
    const review = await checkAttempt(this.env, {
      version: 1,
      roomId: meta.id,
      gameId: attempt.game,
      mode: 'room',
      playerId: attempt.player_id,
      attemptId,
      seed: attempt.seed,
      startedAt: attempt.started_at,
      moves: rows.map(toAnticheatMove),
      result,
    });
    this.storeReview(attemptId, attempt.player_id, attempt.round, review);
    // A rejected attempt shows as void in the list, so everyone needs the new state.
    if (review.response.verdict === 'reject') await this.enqueue(() => this.broadcast());
  }

  private storeReview(attemptId: string, playerId: string, round: number, review: Awaited<ReturnType<typeof checkAttempt>>): void {
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO reviews (attempt_id, player_id, round, verdict, reasons, source, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      attemptId,
      playerId,
      round,
      review.response.verdict,
      JSON.stringify(review.response.reasons),
      review.source,
      Date.now(),
    );
  }

  private async reviewRound(meta: RoomMeta, game: GameRecord): Promise<void> {
    const rows = this.ctx.storage.sql
      .exec<MoveRow>(
        'SELECT player_id, seat, payload, at, client_time FROM moves WHERE round = ? AND accepted = 1 ORDER BY seq',
        game.round,
      )
      .toArray();
    const byPlayer = Map.groupBy(rows, (row) => row.player_id);
    const outcome = game.board.outcome;
    const winner = outcome?.kind === 'win' ? rows.at(-1)?.player_id : undefined;

    await Promise.all(
      Array.from(byPlayer, async ([playerId, playerMoves]) => {
        const attemptId = `${meta.id}.${game.round}.${playerId}`;
        const timeMs = (playerMoves.at(-1)?.at ?? game.startedAt) - game.startedAt;
        const won = outcome?.kind === 'win' ? playerId === winner : undefined;
        const moves = playerMoves.map(toAnticheatMove);
        const review = await checkAttempt(this.env, {
          version: 1,
          roomId: meta.id,
          gameId: GAME_ID,
          mode: 'room',
          playerId,
          attemptId,
          startedAt: game.startedAt,
          moves,
          result: won === undefined ? { timeMs } : { won, timeMs },
        });
        this.storeReview(attemptId, playerId, game.round, review);
      }),
    );
  }

  private onlinePlayers(): Set<string> {
    return new Set(
      this.openSockets()
        .map((ws) => (ws.deserializeAttachment() as SocketTag | null)?.playerId)
        .filter((id): id is string => typeof id === 'string'),
    );
  }

  private playerCount(): number {
    return this.ctx.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM players').one().n;
  }

  private hostId(): string | null {
    const online = this.onlinePlayers();
    const ids = this.ctx.storage.sql.exec<{ id: string }>('SELECT id FROM players ORDER BY joined_at, id').toArray();
    return ids.find((p) => online.has(p.id))?.id ?? null;
  }

  private attempts(round: number): AttemptRow[] {
    return this.ctx.storage.sql.exec<AttemptRow>('SELECT * FROM attempts WHERE round = ? ORDER BY started_at, player_id', round).toArray();
  }

  private attempt(round: number, playerId: string): AttemptRow | undefined {
    return this.ctx.storage.sql
      .exec<AttemptRow>('SELECT * FROM attempts WHERE round = ? AND player_id = ?', round, playerId)
      .toArray()[0];
  }

  private pruneAbsentPlayers(): void {
    const keep = new Set([
      ...this.onlinePlayers(),
      ...this.seats().filter((id): id is string => id !== null),
      ...this.attempts(this.game().round).map((a) => a.player_id),
    ]);
    const absent = this.ctx.storage.sql
      .exec<{ id: string }>('SELECT id FROM players')
      .toArray()
      .filter((p) => !keep.has(p.id));
    for (const { id } of absent) this.ctx.storage.sql.exec('DELETE FROM players WHERE id = ?', id);
  }

  private snapshot(): Snapshot {
    const meta = this.meta();
    const game = this.game();
    const online = this.onlinePlayers();
    const rows = this.ctx.storage.sql.exec<PlayerRow>('SELECT id, name FROM players ORDER BY joined_at, id').toArray();
    const players = rows.map((p) => ({ id: p.id, name: p.name, online: online.has(p.id) }));
    const boards = new Map<string, TrialBoard>();
    const state: PublicState = {
      code: meta?.code ?? '',
      now: Date.now(),
      host: players.find((p) => p.online)?.id ?? null,
      game: game.gameId,
      players,
      seats: this.seats(),
      board:
        game.gameId === THREE_IN_A_ROW_ID
          ? {
              round: game.round,
              cells: game.board.cells,
              turn: game.board.turn,
              outcome: game.board.outcome,
              moves: game.moves,
              lastMoveAt: game.lastMoveAt,
            }
          : null,
      trial: isTrialGame(game.gameId) ? this.publicTrial(game, game.gameId, boards) : null,
    };
    return { state, boards };
  }

  private publicTrial(game: GameRecord, gameId: TrialGameId, boards: Map<string, TrialBoard>): PublicTrial {
    const voided = new Set(
      this.ctx.storage.sql
        .exec<{ player_id: string }>("SELECT player_id FROM reviews WHERE round = ? AND verdict = 'reject'", game.round)
        .toArray()
        .map((r) => r.player_id),
    );
    const attempts = this.attempts(game.round).map((row): PublicAttempt => {
      const board = JSON.parse(row.board) as TrialBoard;
      boards.set(row.player_id, board);
      const { done, total } = trialProgress(board);
      return {
        playerId: row.player_id,
        status: row.status as AttemptStatus,
        startedAt: row.started_at,
        timeMs: row.status === 'playing' ? null : (row.last_move_at ?? row.started_at) - row.started_at,
        done,
        total,
        voided: voided.has(row.player_id),
      };
    });
    const size = (game.seed ? newTrialBoard(gameId, game.seed)?.size : undefined) ?? 0;
    return { game: gameId, round: game.round, size, attempts, mine: null };
  }

  private broadcast(except?: WebSocket, snapshot = this.snapshot()): void {
    for (const ws of this.openSockets()) {
      const tag = ws.deserializeAttachment() as SocketTag | null;
      if (ws !== except && tag) this.send(ws, { t: 'state', state: stateFor(snapshot, tag.playerId) });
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
    const stored = this.ctx.storage.kv.get<Partial<GameRecord>>('game');
    return stored ? { ...newGame(1, THREE_IN_A_ROW_ID), ...stored } : newGame(1, THREE_IN_A_ROW_ID);
  }

  private lastSeq(): number {
    return this.ctx.storage.sql.exec<{ seq: number | null }>('SELECT MAX(seq) AS seq FROM moves').one().seq ?? 0;
  }

  private refuseFull(ws: WebSocket): void {
    this.fail(ws, 'room-full');
    ws.close(CLOSE_ROOM_FULL, 'Room full');
  }

  private markAway(playerId: string): void {
    if (this.onlinePlayers().has(playerId) || !this.seats().includes(playerId)) return;
    this.ctx.storage.kv.put(`away:${playerId}`, Date.now());
  }

  private clearAway(playerId: string): void {
    this.ctx.storage.kv.delete(`away:${playerId}`);
  }

  private awayLongEnough(playerId: string): boolean {
    const since = this.ctx.storage.kv.get<number>(`away:${playerId}`);
    const grace = Number(this.env.SEAT_GRACE_MS ?? DEFAULT_SEAT_GRACE_MS);
    return since === undefined || Date.now() - since >= grace;
  }

  private async touch(): Promise<void> {
    const now = Date.now();
    if (now + IDLE_TTL_MS - this.alarmAt < ALARM_SLACK_MS) return;
    this.alarmAt = now + IDLE_TTL_MS;
    await this.ctx.storage.setAlarm(this.alarmAt);
  }
}

function newGame(round: number, gameId: GameId): GameRecord {
  const seed = isTrialGame(gameId) ? randomTrialSeed(gameId) : null;
  return { round, gameId, seed, board: initialBoard(), moves: 0, startedAt: Date.now(), lastMoveAt: null };
}

function toAnticheatMove(row: MoveRow): AnticheatMove {
  const entry: AnticheatMove = { move: JSON.parse(row.payload) as unknown, serverTime: row.at };
  if (row.client_time !== null) entry.clientTime = row.client_time;
  return entry;
}

function stateFor({ state, boards }: Snapshot, playerId: string): PublicState {
  if (!state.trial) return state;
  return { ...state, trial: { ...state.trial, mine: boards.get(playerId) ?? null } };
}
