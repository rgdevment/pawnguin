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
  type PublicDuel,
  type PublicState,
  type PublicTrial,
  type RejectReason,
  type RoomMode,
  type ServerMessage,
  type SizeMarks,
} from '../shared/protocol';
import {
  applyTrialMove,
  decodeTrialMove,
  encodeTrialMove,
  isTrialGame,
  newTrialBoard,
  replayTrial,
  trialEnd,
  trialProgress,
  trialScore,
  type TrialBoard,
  type TrialGameId,
} from '../shared/games/trials';
import {
  applyDuelMove,
  isDuelGame,
  newDuel,
  replayDuel,
  timeoutOutcome,
  type DuelGameId,
  type DuelOutcome,
  type DuelPosition,
} from '../shared/games/duels';
import { MIN_ENTRANTS, missStart, readyMatchOf, readyMatches, recordGame, renewStarts, rivalBack, withdraw, type KnockoutState } from '../shared/competition/knockout';
import { trialReach } from '../shared/competition/race';
import type { Team } from '../shared/competition/teams';
import type { Seat } from '../shared/games/two-player';
import type { AnticheatResult } from '../anticheat/contract';
import { checkAttempt, type AnticheatEnv, type Review } from './anticheat';
import { onAttemptFinished } from './attempts/finished';
import {
  duelRounds,
  competitionOpen,
  entrantsOf,
  knockoutOf,
  knockoutRunning,
  matchAt,
  matchTable,
  mayRace,
  openCompetition,
  publicCompetition,
  raceFinished,
  viewedMatch,
  type Competition,
  type Table,
  type Watch,
} from './competition';
import { changeTeams, drawLineUp, keepPlaced, knownTeams, type TeamsMessage } from './teams';
import {
  DUELS_TABLE,
  anticheatRequests,
  clockLimit,
  clockOf,
  drawAccepted,
  duelOutcome,
  newOffer,
  playersOf,
  publicDuel,
  resultsOf,
  turnAt,
  waitingDuel,
  type DrawOffer,
  type DuelEnv,
  type DuelRow,
} from './duel-record';
import { groupMarks, marksFor } from './group-marks';
import { GAME_ID, SEATS, applyMove, initialBoard, parseMove, type BoardState, type RulesVerdict } from './games/three-in-a-row';
import { randomTrialSeed } from './games/seeds';
import { mergeLog, parseLog, toAnticheatMove, type LogEntry } from './move-log';
import { randomId, randomToken, sha256Hex } from './random';

interface Pending {
  round: number;
  entries: LogEntry[];
  rejected: number;
}

interface SocketTag {
  playerId: string;
  pending?: Pending;
  offer?: DrawOffer;
  watch?: Watch;
}

interface Buffered {
  holders: WebSocket[];
  entries: LogEntry[];
  rejected: number;
}

type RoomEnv = Env & AnticheatEnv & DuelEnv;

interface RoomMeta {
  id: string;
  code: string;
  createdAt: number;
  mode?: RoomMode;
}

interface ThreeMove {
  playerId: string;
  cell: number;
  at: number;
  clientTime?: number;
}

interface GameRecord {
  round: number;
  gameId: GameId;
  seed: string | null;
  board: BoardState;
  moves: number;
  log: ThreeMove[];
  startedAt: number;
  lastMoveAt: number | null;
  competition?: Competition;
}

interface PlayerRow extends Record<string, SqlStorageValue> {
  id: string;
  name: string;
}

interface AttemptRow extends Record<string, SqlStorageValue> {
  round: number;
  player_id: string;
  game: string;
  mode: string;
  seed: string;
  started_at: number;
  ended_at: number | null;
  status: string;
  log: string;
  rejected: number;
  ticket: string | null;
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
  game: GameRecord;
  boards: Map<string, TrialBoard>;
  duels: Map<number, PublicDuel>;
}

const IDLE_TTL_MS = 24 * 60 * 60 * 1000;
const ALARM_SLACK_MS = 60 * 60 * 1000;
const DEFAULT_SEAT_GRACE_MS = 30_000;
const STALE_ATTEMPT_MS = 5 * 60 * 1000;
const CLOSE_ROOM_FULL = 4403;
const MAX_CACHED_POSITIONS = 64;
const MAX_PLAYERS = 64;
const MAX_SOCKETS = 64;
const MAX_ATTEMPT_MOVES = 400;
const SOLO_START_GAP_MS = 3000;
const SOLO_SIZES: Record<TrialGameId, readonly number[]> = { 'knight-tour': [5, 6, 7, 8], 'magic-square': [3, 4] };
// Moves wait in the player's socket attachment and reach storage in batches; a restart loses at most this many.
const FLUSH_EVERY = 32;
const BURST_MESSAGES = 20;
const MESSAGES_PER_SECOND = 5;
const encoder = new TextEncoder();

interface Bucket {
  warned: boolean;
  tokens: number;
  at: number;
}

export class Room extends DurableObject<RoomEnv> {
  private queue: Promise<void> = Promise.resolve();
  private readonly buckets = new WeakMap<WebSocket, Bucket>();
  private alarmAt = 0;
  private rowsWritten = 0;
  private recovered = false;
  private readonly boards = new Map<string, TrialBoard>();
  private records: { game: TrialGameId; marks: SizeMarks[] } | null = null;
  // The last position of each game for two, by its round.
  private readonly positions = new Map<number, { plies: number; value: DuelPosition }>();
  // Waking from hibernation keeps the sockets; a restart loses them, and with them the moves they buffered.
  private readonly coldStart: boolean;
  private readonly departed = new WeakSet<WebSocket>();
  // Sockets already closed whose `leave` still waits its turn: their buffered moves count until it runs.
  private readonly closing = new Set<WebSocket>();
  private readonly written = new WeakSet<WebSocket>();

  constructor(ctx: DurableObjectState, env: RoomEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        joined_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reviews (
        attempt_id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL,
        round INTEGER NOT NULL,
        verdict TEXT NOT NULL,
        reasons TEXT NOT NULL,
        source TEXT NOT NULL,
        at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS attempts (
        round INTEGER NOT NULL,
        player_id TEXT NOT NULL,
        game TEXT NOT NULL,
        mode TEXT NOT NULL,
        seed TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        status TEXT NOT NULL,
        log TEXT NOT NULL,
        rejected INTEGER NOT NULL,
        ticket TEXT,
        PRIMARY KEY (round, player_id)
      ) WITHOUT ROWID;
      ${DUELS_TABLE}
    `);
    this.coldStart = ctx.getWebSockets().length === 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
  }

  async create(code: string, mode: RoomMode = 'room'): Promise<boolean> {
    if (this.meta()) return false;
    this.put<RoomMeta>('meta', { id: `${code}-${randomId()}`, code, createdAt: Date.now(), mode });
    this.put<(string | null)[]>('seats', Array<string | null>(SEATS).fill(null));
    this.put<GameRecord>('game', newGame(1, mode === 'solo' ? 'knight-tour' : THREE_IN_A_ROW_ID));
    await this.touch();
    return true;
  }

  exists(): boolean {
    return this.meta() !== undefined;
  }

  writes(): number {
    return this.rowsWritten;
  }

  reviews(): ReviewRow[] {
    return this.sql<ReviewRow>('SELECT * FROM reviews ORDER BY at');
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
    this.closing.add(ws);
    return this.enqueue(() => this.leave(ws));
  }

  override webSocketError(ws: WebSocket): Promise<void> {
    this.closing.add(ws);
    return this.enqueue(() => this.leave(ws));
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
    const meta = this.meta();
    if (!meta) return ws.close(4404, 'Room closed');
    this.recover(meta);
    this.settleClocks(meta);
    if (this.settleRace()) this.broadcast();

    if (msg.t === 'hello') {
      await this.hello(ws, msg);
    } else {
      const tag = this.tagOf(ws);
      if (!tag) return this.fail(ws, 'hello-first');
      if (msg.t === 'move') this.move(ws, meta, tag.playerId, msg);
      else if (msg.t === 'pick') this.pick(ws, tag.playerId, msg.game);
      else if (msg.t === 'start') this.startAttempt(ws, meta, tag.playerId, msg);
      else if (msg.t === 'quit') this.quit(ws, meta, tag.playerId);
      else if (msg.t === 'draw') this.offerDraw(ws, meta, tag.playerId);
      else if (msg.t === 'reset') this.reset(ws, tag.playerId);
      else if (msg.t === 'compete') this.compete(ws, tag.playerId, msg.game);
      else if (msg.t === 'close') this.closeCompetition(ws, tag.playerId);
      else if (msg.t === 'withdraw') this.withdraw(ws, meta, tag.playerId);
      else if (msg.t === 'watch') this.watch(ws, tag, msg.match);
      else if (msg.t === 'teams' || msg.t === 'team' || msg.t === 'deal') this.teamUp(ws, tag.playerId, msg);
      else if (msg.t !== 'flag') this.seatAction(ws, tag.playerId, msg.t);
    }
    await this.touch();
  }

  private leave(ws: WebSocket): void {
    // An error may be followed by a close for the same socket; its moves must be written once.
    if (this.departed.has(ws)) return void this.closing.delete(ws);
    this.departed.add(ws);
    const tag = this.tagOf(ws);
    if (tag) {
      const attempt = this.attempt(this.game().round, tag.playerId);
      if (attempt?.status === 'playing') this.flush(attempt);
      const duel = this.runningDuelOf(tag.playerId);
      if (duel) this.flushDuel(duel);
      this.markAway(tag.playerId);
      this.settleRace();
    }
    this.closing.delete(ws);
    this.broadcast();
  }

  private async hello(ws: WebSocket, msg: Extract<ClientMessage, { t: 'hello' }>): Promise<void> {
    const name = cleanName(msg.name);
    if (!name) return this.fail(ws, 'bad-name');

    const current = this.tagOf(ws);
    let player: PlayerRow | undefined;
    let token = msg.token;
    if (current) {
      player = this.sql<PlayerRow>('SELECT id, name FROM players WHERE id = ?', current.playerId)[0];
    } else if (token) {
      const hash = await sha256Hex(token);
      player = this.sql<PlayerRow>('SELECT id, name FROM players WHERE token_hash = ?', hash)[0];
    }

    if (player) {
      if (player.name !== name) this.sql('UPDATE players SET name = ? WHERE id = ?', name, player.id);
    } else {
      const cap = this.meta()?.mode === 'solo' ? 1 : MAX_PLAYERS;
      if (this.playerCount() >= cap && cap === MAX_PLAYERS) this.pruneAbsentPlayers();
      if (this.playerCount() >= cap) return this.refuseFull(ws);
      token = randomToken();
      player = { id: randomId(), name };
      this.sql(
        'INSERT INTO players (id, token_hash, name, joined_at) VALUES (?, ?, ?, ?)',
        player.id,
        await sha256Hex(token),
        name,
        Date.now(),
      );
    }

    const tag: SocketTag = { ...current, playerId: player.id };
    const returning = !this.onlinePlayers().has(player.id);
    ws.serializeAttachment(tag);
    this.clearAway(player.id);
    if (returning) this.welcomeRival(player.id);
    const snapshot = this.snapshot();
    this.send(ws, { t: 'welcome', you: { id: player.id, name }, token: current ? '' : (token ?? ''), state: this.stateFor(snapshot, tag) });
    this.broadcast(ws, null, snapshot);
  }

  private seatAction(ws: WebSocket, playerId: string, action: 'sit' | 'stand'): void {
    const seats = this.seats();
    const seat = seats.indexOf(playerId);

    if (action === 'sit') {
      if (seat >= 0) return this.broadcast();
      if (this.seatsLocked()) return this.reject(ws, 'game-in-progress');
      const online = this.onlinePlayers();
      const free = seats.findIndex((owner) => owner === null || !online.has(owner));
      if (free < 0) return this.reject(ws, 'no-free-seat');
      const owner = seats[free];
      if (owner && !this.awayLongEnough(owner)) return this.reject(ws, 'seat-held');
      seats[free] = playerId;
      this.put('seats', seats);
      const game = this.game();
      if (game.gameId === THREE_IN_A_ROW_ID && game.moves === 0 && !seats.includes(null)) {
        this.put<GameRecord>('game', { ...game, startedAt: Date.now() });
      }
    } else {
      if (seat < 0) return this.reject(ws, 'not-seated');
      if (this.seatsLocked()) return this.reject(ws, 'game-in-progress');
      seats[seat] = null;
      this.put('seats', seats);
    }
    this.broadcast();
  }

  private reset(ws: WebSocket, playerId: string): void {
    const game = this.game();
    if (isTrialGame(game.gameId)) return this.pick(ws, playerId, game.gameId);
    if (game.competition) return this.pick(ws, playerId, game.gameId);
    if (!this.seats().includes(playerId)) return this.reject(ws, 'not-seated');
    if (this.roundBusy(game)) return this.reject(ws, 'game-in-progress');
    if (this.roundUnplayed(game)) return this.broadcast();
    this.put<GameRecord>('game', newGame(game.round + 1, game.gameId));
    this.broadcast();
  }

  private pick(ws: WebSocket, playerId: string, gameId: GameId): void {
    if (this.hostId() !== playerId) return this.reject(ws, 'not-host');
    if (this.meta()?.mode === 'solo' && !isTrialGame(gameId)) return this.reject(ws, 'bad-move');
    const game = this.game();
    if (this.roundBusy(game)) return this.reject(ws, 'game-in-progress');
    if (gameId === game.gameId && this.roundUnplayed(game)) return this.broadcast();
    this.closeAbandonedAttempts(game.round);
    this.put<GameRecord>('game', nextGame(game, gameId));
    this.broadcast();
  }

  // A new round would be the same empty board, so it is not worth a row; a trial draws another board each time.
  private roundUnplayed(game: GameRecord): boolean {
    if (isTrialGame(game.gameId) || game.competition) return false;
    return isDuelGame(game.gameId) ? this.duel(game.round) === undefined : game.moves === 0;
  }

  private roundBusy(game: GameRecord): boolean {
    if (isDuelGame(game.gameId)) return this.seatsLocked();
    if (!isTrialGame(game.gameId)) return game.moves > 0 && !game.board.outcome;
    // An open race may have nobody playing right now; its results are only given up by closing it.
    if (game.competition) return game.competition.format === 'race' && !game.competition.closed && this.attempts(game.round).length > 0;
    const online = this.onlinePlayers();
    const pending = this.pendingByPlayer(game.round);
    const now = Date.now();
    return this.attempts(game.round).some((a) => {
      if (a.status !== 'playing') return false;
      const lastActive = Math.max(a.started_at, ...this.logOf(a, pending).map((e) => e[1]));
      if (now - lastActive > STALE_ATTEMPT_MS) return false;
      return online.has(a.player_id) || !this.awayLongEnough(a.player_id);
    });
  }

  private closeAbandonedAttempts(round: number): void {
    const meta = this.meta();
    for (const attempt of this.attempts(round)) {
      if (attempt.status !== 'playing') continue;
      const ended = this.flush(attempt, { status: 'quit', at: Date.now() });
      if (meta) this.ctx.waitUntil(this.reviewAttempt(meta, ended));
    }
  }

  private startAttempt(ws: WebSocket, meta: RoomMeta, playerId: string, msg: Extract<ClientMessage, { t: 'start' }>): void {
    let game = this.game();
    const solo = meta.mode === 'solo';
    const gameId = solo ? (msg.game ?? game.gameId) : game.gameId;
    if (!isTrialGame(gameId)) return this.reject(ws, 'bad-move');
    if (game.competition?.format === 'race' && game.competition.closed) return this.reject(ws, 'competition-over');
    if (!mayRace(game, playerId)) return this.reject(ws, 'not-in-competition');
    const existing = this.attempt(game.round, playerId);
    if (existing && !solo) return this.reject(ws, 'already-played');
    if (existing?.status === 'playing') return this.reject(ws, 'game-in-progress');
    if (solo) {
      const last = this.sql<{ at: number | null }>('SELECT MAX(started_at) AS at FROM attempts WHERE player_id = ?', playerId)[0]?.at;
      if (last !== null && last !== undefined && Date.now() - last < SOLO_START_GAP_MS) return this.reject(ws, 'too-soon');
      if (msg.size !== undefined && !SOLO_SIZES[gameId].includes(msg.size)) return this.reject(ws, 'bad-move');
      // Alone, every attempt gets a board of its own, of the size the player chose.
      game = nextGame(game, gameId, msg.size);
      this.put<GameRecord>('game', game);
    }
    if (!game.seed || !newTrialBoard(gameId, game.seed)) return this.reject(ws, 'bad-move');
    this.sql(
      `INSERT INTO attempts (round, player_id, game, mode, seed, started_at, ended_at, status, log, rejected, ticket)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'playing', '[]', 0, ?)`,
      game.round,
      playerId,
      gameId,
      meta.mode ?? 'room',
      game.seed,
      Date.now(),
      msg.ticket ?? null,
    );
    this.broadcast();
  }

  private quit(ws: WebSocket, meta: RoomMeta, playerId: string): void {
    if (isDuelGame(this.game().gameId)) return this.resign(ws, meta, playerId);
    const attempt = this.attempt(this.game().round, playerId);
    if (!attempt) return this.reject(ws, 'no-attempt');
    if (attempt.status !== 'playing') return this.reject(ws, 'game-over');
    const ended = this.flush(attempt, { status: 'quit', at: Date.now() });
    this.settleRace();
    this.broadcast();
    this.ctx.waitUntil(this.reviewAttempt(meta, ended));
  }

  private move(ws: WebSocket, meta: RoomMeta, playerId: string, msg: Extract<ClientMessage, { t: 'move' }>): void {
    const { move: rawMove, clientTime } = msg;
    const game = this.game();
    if (isTrialGame(game.gameId)) return this.trialMove(ws, meta, game.round, game.gameId, playerId, rawMove, clientTime);
    if (isDuelGame(game.gameId)) return this.duelMove(ws, meta, game, game.gameId, playerId, msg);
    const seat = this.seats().indexOf(playerId);
    const move = parseMove(rawMove);
    const at = Date.now();

    let rules: RulesVerdict;
    if (seat < 0) rules = { ok: false, reason: 'not-seated' };
    else if (this.seats().includes(null)) rules = { ok: false, reason: 'waiting-for-players' };
    else if (!move) rules = { ok: false, reason: 'bad-move' };
    else rules = applyMove(game.board, seat, move);
    if (!rules.ok || !move) return this.reject(ws, rules.ok ? 'bad-move' : rules.reason);

    const entry: ThreeMove = { playerId, cell: move.cell, at };
    if (clientTime !== undefined) entry.clientTime = clientTime;
    const next: GameRecord = { ...game, board: rules.state, moves: game.moves + 1, lastMoveAt: at, log: [...game.log, entry] };
    this.put<GameRecord>('game', next);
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
    let attempt = this.attempt(round, playerId);
    if (!attempt) return this.reject(ws, 'no-attempt');
    if (attempt.status !== 'playing') return this.reject(ws, 'game-over');
    // Another socket of the same player may hold buffered moves; they go first so the log keeps its order.
    if (this.openSockets().some((other) => other !== ws && this.tagOf(other)?.pending?.round === round && this.tagOf(other)?.playerId === playerId)) {
      attempt = this.flush(attempt);
    }

    const tag = this.tagOf(ws) as SocketTag;
    const pending: Pending = tag.pending?.round === round ? tag.pending : { round, entries: [], rejected: 0 };
    const log = [...parseLog(attempt.log), ...pending.entries];
    const board = replayTrial(gameId, attempt.seed, log.map((e) => e[0]));
    const verdict = !board
      ? ({ ok: false, reason: 'bad-move' } as const)
      : log.length >= MAX_ATTEMPT_MOVES
        ? ({ ok: false, reason: 'move-limit' } as const)
        : applyTrialMove(board, rawMove);
    if (!verdict.ok) {
      ws.serializeAttachment({ ...tag, pending: { ...pending, rejected: pending.rejected + 1 } } satisfies SocketTag);
      return this.reject(ws, verdict.reason);
    }

    const at = Date.now();
    const entry: LogEntry = clientTime === undefined ? [encodeTrialMove(verdict.move), at] : [encodeTrialMove(verdict.move), at, clientTime];
    ws.serializeAttachment({ ...tag, pending: { ...pending, entries: [...pending.entries, entry] } } satisfies SocketTag);
    const end = trialEnd(verdict.board);
    if (end) {
      const ended = this.flush(attempt, { status: end, at });
      this.settleRace();
      this.broadcast();
      this.ctx.waitUntil(this.reviewAttempt(meta, ended));
      return;
    }
    if (pending.entries.length + 1 >= FLUSH_EVERY) this.flush(attempt);
    this.broadcast();
  }

  // Writes the buffered moves of every socket of the attempt's player in one row, optionally ending the attempt.
  private flush(attempt: AttemptRow, end?: { status: Exclude<AttemptStatus, 'playing'>; at: number }): AttemptRow {
    const buffered = this.buffered(attempt.round, [attempt.player_id]);
    const { entries, rejected } = buffered;
    if (entries.length === 0 && rejected === 0 && !end) return attempt;
    const log = JSON.stringify([...parseLog(attempt.log), ...entries]);
    const status = end?.status ?? attempt.status;
    const endedAt = end?.at ?? attempt.ended_at;
    this.sql(
      'UPDATE attempts SET log = ?, rejected = rejected + ?, status = ?, ended_at = ? WHERE round = ? AND player_id = ?',
      log,
      rejected,
      status,
      endedAt,
      attempt.round,
      attempt.player_id,
    );
    this.clearBuffered(buffered);
    if (end) this.records = null;
    return { ...attempt, log, rejected: attempt.rejected + rejected, status, ended_at: endedAt };
  }

  private buffered(round: number, playerIds: readonly string[]): Buffered {
    const sockets = new Set([...this.openSockets(), ...this.closing]);
    const holders = [...sockets].filter((ws) => {
      const tag = this.tagOf(ws);
      return !this.written.has(ws) && tag !== null && playerIds.includes(tag.playerId) && tag.pending?.round === round;
    });
    const pending = holders.flatMap((ws) => this.tagOf(ws)?.pending ?? []);
    return {
      holders,
      entries: pending.flatMap((p) => p.entries).sort((a, b) => a[1] - b[1]),
      rejected: pending.reduce((sum, p) => sum + p.rejected, 0),
    };
  }

  private clearBuffered({ holders }: Buffered): void {
    for (const ws of holders) {
      try {
        const { pending: _written, ...tag } = this.tagOf(ws) as SocketTag;
        ws.serializeAttachment(tag satisfies SocketTag);
      } catch {
        // A closed socket may keep its attachment; it must not be flushed twice.
        this.written.add(ws);
      }
    }
  }

  private duelMove(
    ws: WebSocket,
    meta: RoomMeta,
    game: GameRecord,
    gameId: DuelGameId,
    playerId: string,
    { move: rawMove, clientTime, round: sentFor }: Extract<ClientMessage, { t: 'move' }>,
  ): void {
    const table = this.tableOf(game, playerId);
    if (!table) return this.reject(ws, 'no-match');
    const { round, players } = table;
    // The next game may be waiting already: a late move must not open it.
    if (sentFor !== undefined && sentFor !== round) return this.reject(ws, 'game-over');
    const duel = this.duel(round);
    const seat = players.indexOf(playerId);
    if (seat !== 0 && seat !== 1) return this.reject(ws, 'not-seated');
    if (players.includes(null)) return this.reject(ws, 'waiting-for-players');
    if (duel?.outcome) return this.reject(ws, 'game-over');
    // The first move locks the seats and starts the rival's clock, so the rival has to be there.
    if (!duel && !this.allOnline(players)) return this.reject(ws, 'waiting-for-players');

    const log = duel ? this.duelLog(duel) : [];
    const verdict = applyDuelMove(duel ? this.positionOf(duel, log) : newDuel(gameId), seat, rawMove);
    const tag = this.tagOf(ws) as SocketTag;
    const pending: Pending = tag.pending?.round === round ? tag.pending : { round, entries: [], rejected: 0 };
    if (!verdict.ok) {
      ws.serializeAttachment({ ...tag, pending: { ...pending, rejected: pending.rejected + 1 } } satisfies SocketTag);
      return this.reject(ws, verdict.reason);
    }

    // Buffered moves of both players are put back in order by their time, so no two may share it.
    const at = Math.max(Date.now(), (log.at(-1)?.[1] ?? 0) + 1);
    const entry: LogEntry = clientTime === undefined ? [verdict.code, at] : [verdict.code, at, clientTime];
    this.cachePosition(round, log.length + 1, verdict.position);
    if (!duel) {
      this.sql(
        'INSERT INTO duels (round, game, first_id, second_id, started_at, limit_ms, log, rejected) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
        round,
        gameId,
        players[0] as string,
        players[1] as string,
        at,
        clockLimit(this.env, gameId),
        JSON.stringify([entry]),
      );
      return this.broadcast();
    }
    ws.serializeAttachment({ ...tag, pending: { ...pending, entries: [...pending.entries, entry] } } satisfies SocketTag);
    const { outcome } = verdict.position.board.state;
    if (outcome) this.endDuel(meta, duel, outcome, at);
    else if (log.length + 1 - parseLog(duel.log).length >= FLUSH_EVERY) this.flushDuel(duel);
    // Any other move only concerns whoever looks at that game.
    if (outcome) this.broadcast();
    else this.broadcast(undefined, matchAt(game, round));
  }

  private offerDraw(ws: WebSocket, meta: RoomMeta, playerId: string): void {
    const duel = this.duelToSettle(ws, playerId);
    if (!duel) return;
    const seat: Seat = duel.first_id === playerId ? 0 : 1;
    const plies = this.duelLog(duel).length;
    const offeredBy = this.offerOf(duel, plies);
    if (drawAccepted(offeredBy, seat)) this.endDuel(meta, duel, { kind: 'draw', reason: 'agreement' }, Date.now());
    else if (offeredBy === null) ws.serializeAttachment({ ...(this.tagOf(ws) as SocketTag), offer: newOffer(duel.round, plies, seat) } satisfies SocketTag);
    this.broadcast();
  }

  private resign(ws: WebSocket, meta: RoomMeta, playerId: string): void {
    const duel = this.duelToSettle(ws, playerId);
    if (!duel) return;
    this.endDuel(meta, duel, resignation(duel, playerId), Date.now());
    this.broadcast();
  }

  // The game its players may agree to draw or resign now; anyone else, or any other moment, is rejected.
  private duelToSettle(ws: WebSocket, playerId: string): DuelRow | null {
    const game = this.game();
    const table = isDuelGame(game.gameId) ? this.tableOf(game, playerId) : null;
    const duel = table ? this.duel(table.round) : undefined;
    let reason: RejectReason | null = null;
    if (!duel) reason = 'not-started';
    else if (!playersOf(duel).includes(playerId)) reason = 'not-seated';
    else if (duel.outcome) reason = 'game-over';
    if (reason || !duel) {
      this.reject(ws, reason ?? 'not-started');
      return null;
    }
    return duel;
  }

  // Runs before every message, so nothing a player sends after the deadline counts; the game ends at the deadline itself.
  private settleClocks(meta: RoomMeta): void {
    const now = Date.now();
    let settled = false;
    for (const duel of this.runningDuels()) {
      const log = this.duelLog(duel);
      const { deadline } = clockOf(duel, log, now);
      if (now < deadline) continue;
      this.endDuel(meta, duel, timeoutOutcome(this.positionOf(duel, log).board), deadline);
      settled = true;
    }
    const online = this.onlinePlayers();
    const missed = this.updateKnockout((state) => {
      const live = this.liveMatches();
      const waiting = readyMatches(state).filter((id) => !live.includes(id));
      const isOnline = (id: string | null | undefined): boolean => typeof id === 'string' && online.has(id);
      return waiting.reduce((next, id) => {
        const [upper, lower] = state.matches[id]!.players;
        return missStart(next, id, [isOnline(upper), isOnline(lower)], now);
      }, state);
    });
    if (settled || missed) this.broadcast();
  }

  private endDuel(meta: RoomMeta, duel: DuelRow, outcome: DuelOutcome, at: number): void {
    const ended = this.flushDuel(duel, { outcome, at });
    this.recordMatch(ended, outcome);
    this.ctx.waitUntil(this.reviewDuel(meta, ended));
  }

  // Both rows are written in the same turn, so a restart finds either both or none.
  private recordMatch(duel: DuelRow, outcome: DuelOutcome): void {
    const game = this.game();
    const match = matchAt(game, duel.round);
    if (match === null) return;
    const now = Date.now();
    const results = resultsOf(duel, outcome, clockOf(duel, parseLog(duel.log), now));
    // A flag may have fallen long ago, but the next match only opens now.
    this.updateKnockout((state) => recordGame(state, match, duel.round, results, now));
    // Its players keep the final position in front of them until their next match.
    for (const ws of this.openSockets()) {
      const tag = this.tagOf(ws);
      if (tag && playersOf(duel).includes(tag.playerId)) ws.serializeAttachment({ ...tag, watch: { round: game.round, match } } satisfies SocketTag);
    }
  }

  private updateKnockout(change: (state: KnockoutState) => KnockoutState): boolean {
    const game = this.game();
    if (game.competition?.format !== 'knockout') return false;
    const { state } = game.competition;
    const next = change(state);
    if (next === state) return false;
    this.put<GameRecord>('game', { ...game, competition: { ...game.competition, state: next } });
    return true;
  }

  private compete(ws: WebSocket, playerId: string, gameId: GameId): void {
    if (this.hostId() !== playerId) return this.reject(ws, 'not-host');
    if (this.meta()?.mode === 'solo') return this.reject(ws, 'bad-move');
    const game = this.game();
    if (this.roundBusy(game)) return this.reject(ws, 'game-in-progress');
    const online = [...this.onlinePlayers()];
    if (online.length < MIN_ENTRANTS) return this.reject(ws, 'too-few-players');
    const teams = this.teams();
    const lined = teams && drawLineUp(teams, online);
    if (teams && !lined) return this.reject(ws, 'too-few-teams');
    const kept = teams && lined && keepPlaced(teams, lined);
    if (kept !== teams) this.put('teams', kept);
    this.closeAbandonedAttempts(game.round);
    this.put<GameRecord>('game', openCompetition(nextGame(game, gameId), online, Date.now(), lined));
    this.broadcast();
  }

  private teamUp(ws: WebSocket, playerId: string, msg: TeamsMessage): void {
    if (this.meta()?.mode === 'solo') return this.reject(ws, 'bad-move');
    if (competitionOpen(this.game())) return this.reject(ws, 'game-in-progress');
    const teams = this.teams();
    const next = changeTeams(teams, msg, { playerId, isHost: this.hostId() === playerId, online: [...this.onlinePlayers()] });
    if (typeof next === 'string') return this.reject(ws, next);
    if (next !== teams) this.put('teams', next);
    this.broadcast();
  }

  // Ends a race with whoever took part; a race nobody started or an unfinished knockout is called off.
  private closeCompetition(ws: WebSocket, playerId: string): void {
    if (this.hostId() !== playerId) return this.reject(ws, 'not-host');
    const game = this.game();
    const race = game.competition?.format === 'race' && !game.competition.closed ? game.competition : null;
    if (!race && !knockoutRunning(game)) return this.reject(ws, 'competition-over');
    if (race && this.attempts(game.round).length > 0) {
      this.closeAbandonedAttempts(game.round);
      this.put<GameRecord>('game', { ...game, competition: { ...race, closed: true } });
    } else {
      this.put<GameRecord>('game', nextGame(game, game.gameId));
    }
    this.broadcast();
  }

  private settleRace(): boolean {
    const game = this.game();
    if (game.competition?.format !== 'race' || game.competition.closed) return false;
    const attempts = this.attempts(game.round).map((a) => ({ playerId: a.player_id, status: a.status as AttemptStatus }));
    const online = this.onlinePlayers();
    if (!raceFinished(game, attempts, (id) => online.has(id) || !this.awayLongEnough(id))) return false;
    this.put<GameRecord>('game', { ...game, competition: { ...game.competition, closed: true } });
    return true;
  }

  private stillToRace(playerId: string): boolean {
    const game = this.game();
    if (game.competition?.format !== 'race' || game.competition.closed) return false;
    return game.competition.entrants.includes(playerId) && !this.attempt(game.round, playerId);
  }

  // A restart drops everyone at once: whoever was here and is still to race has not been marked as away yet.
  private holdRacePlaces(): void {
    for (const id of entrantsOf(this.game())) {
      if (this.stillToRace(id) && this.ctx.storage.kv.get(`away:${id}`) === undefined) this.markAway(id);
    }
  }

  private welcomeRival(playerId: string): void {
    const live = this.liveMatches();
    this.updateKnockout((state) => {
      const match = readyMatchOf(state, playerId);
      return match === null || live.includes(match) ? state : rivalBack(state, playerId, Date.now());
    });
  }

  private withdraw(ws: WebSocket, meta: RoomMeta, playerId: string): void {
    const state = knockoutOf(this.game());
    if (!state?.entrants.includes(playerId) || state.withdrawn.includes(playerId)) return this.reject(ws, 'not-in-competition');
    if (!knockoutRunning(this.game())) return this.reject(ws, 'competition-over');
    const duel = this.runningDuelOf(playerId);
    if (duel) this.endDuel(meta, duel, resignation(duel, playerId), Date.now());
    this.updateKnockout((current) => withdraw(current, playerId, Date.now()));
    this.broadcast();
  }

  private watch(ws: WebSocket, tag: SocketTag, match: number): void {
    const game = this.game();
    if (!matchTable(game, match)) return this.reject(ws, 'no-match');
    const watching: SocketTag = { ...tag, watch: { round: game.round, match } };
    ws.serializeAttachment(watching);
    this.send(ws, { t: 'state', state: this.stateFor(this.snapshot(), watching) });
  }

  // One row for both players' buffered moves: writing only one side would leave a log with gaps.
  private flushDuel(duel: DuelRow, end?: { outcome: DuelOutcome; at: number }): DuelRow {
    const buffered = this.buffered(duel.round, playersOf(duel));
    const { entries, rejected } = buffered;
    if (entries.length === 0 && rejected === 0 && !end) return duel;
    const log = JSON.stringify(mergeLog(parseLog(duel.log), entries));
    const outcome = end ? JSON.stringify(end.outcome) : duel.outcome;
    const endedAt = end?.at ?? duel.ended_at;
    this.sql('UPDATE duels SET log = ?, rejected = rejected + ?, outcome = ?, ended_at = ? WHERE round = ?', log, rejected, outcome, endedAt, duel.round);
    this.clearBuffered(buffered);
    return { ...duel, log, rejected: duel.rejected + rejected, outcome, ended_at: endedAt };
  }

  private async reviewDuel(meta: RoomMeta, duel: DuelRow): Promise<void> {
    const outcome = duelOutcome(duel);
    if (!outcome) return;
    await Promise.all(
      anticheatRequests(meta.id, duel, outcome, parseLog(duel.log)).map(async (request) => {
        this.storeReview(request.attemptId, request.playerId, duel.round, await checkAttempt(this.env, request));
      }),
    );
  }

  private duel(round: number): DuelRow | undefined {
    return this.sql<DuelRow>('SELECT * FROM duels WHERE round = ?', round)[0];
  }

  // One game between the two seats or, in a knockout, one per match being played.
  private runningDuels(): DuelRow[] {
    const game = this.game();
    if (!isDuelGame(game.gameId)) return [];
    const { from, to } = duelRounds(game);
    return this.sql<DuelRow>('SELECT * FROM duels WHERE round BETWEEN ? AND ? AND outcome IS NULL', from, to);
  }

  private runningDuelOf(playerId: string): DuelRow | undefined {
    return this.runningDuels().find((duel) => playersOf(duel).includes(playerId));
  }

  private liveMatches(): number[] {
    const game = this.game();
    return this.runningDuels().flatMap((duel) => matchAt(game, duel.round) ?? []);
  }

  private seatsLocked(): boolean {
    return knockoutRunning(this.game()) || this.runningDuels().length > 0;
  }

  // Where a player's moves go: the two seats or, in a knockout, the match that waits for them.
  private tableOf(game: GameRecord, playerId: string): Table | null {
    const state = knockoutOf(game);
    if (state) {
      const match = readyMatchOf(state, playerId);
      return match === null ? null : matchTable(game, match);
    }
    const duel = this.duel(game.round);
    return { round: game.round, players: duel ? playersOf(duel) : seatPair(this.seats()) };
  }

  private duelLog(duel: DuelRow): LogEntry[] {
    return mergeLog(parseLog(duel.log), this.buffered(duel.round, playersOf(duel)).entries);
  }

  private positionOf(duel: DuelRow, log: readonly LogEntry[]): DuelPosition {
    const cached = this.positions.get(duel.round);
    if (cached?.plies === log.length) return cached.value;
    return this.cachePosition(duel.round, log.length, replayDuel(duel.game as DuelGameId, log.map((entry) => entry[0])));
  }

  private cachePosition(round: number, plies: number, value: DuelPosition): DuelPosition {
    if (this.positions.size >= MAX_CACHED_POSITIONS) this.positions.clear();
    this.positions.set(round, { plies, value });
    return value;
  }

  private offerOf(duel: DuelRow, plies: number): Seat | null {
    for (const ws of this.openSockets()) {
      const tag = this.tagOf(ws);
      if (tag?.offer?.round !== duel.round || plies > tag.offer.until) continue;
      if (tag.playerId === duel.first_id) return 0;
      if (tag.playerId === duel.second_id) return 1;
    }
    return null;
  }

  // After a restart the last saved position may be many moves old: that time was not the player's to spend.
  private creditDowntime(): void {
    for (const duel of this.runningDuels()) {
      if (playersOf(duel).every((id) => this.ctx.storage.kv.get(`away:${id}`) !== undefined)) continue;
      const log = parseLog(duel.log);
      const lost = Date.now() - (log.at(-1)?.[1] ?? duel.started_at);
      const column = turnAt(log.length) === 0 ? 'first_credit_ms' : 'second_credit_ms';
      this.sql(`UPDATE duels SET ${column} = ${column} + ? WHERE round = ?`, lost, duel.round);
    }
  }

  private async reviewRound(meta: RoomMeta, game: GameRecord): Promise<void> {
    const byPlayer = Map.groupBy(game.log, (m) => m.playerId);
    const outcome = game.board.outcome;
    const winner = outcome?.kind === 'win' ? game.log.at(-1)?.playerId : undefined;

    await Promise.all(
      Array.from(byPlayer, async ([playerId, playerMoves]) => {
        const attemptId = `${meta.id}.${game.round}.${playerId}`;
        const timeMs = (playerMoves.at(-1)?.at ?? game.startedAt) - game.startedAt;
        const result: AnticheatResult = { won: playerId === winner, timeMs };
        if (outcome?.kind === 'draw') result.draw = true;
        const moves = playerMoves.map((m) => toAnticheatMove({ cell: m.cell }, m.at, m.clientTime));
        const review = await checkAttempt(this.env, {
          version: 1,
          roomId: meta.id,
          gameId: GAME_ID,
          mode: 'room',
          playerId,
          attemptId,
          startedAt: game.startedAt,
          moves,
          result,
        });
        this.storeReview(attemptId, playerId, game.round, review);
      }),
    );
  }

  private async reviewAttempt(meta: RoomMeta, attempt: AttemptRow): Promise<void> {
    if (!isTrialGame(attempt.game)) return;
    const gameId = attempt.game;
    const log = parseLog(attempt.log);
    const board = replayTrial(gameId, attempt.seed, log.map((e) => e[0])) ?? newTrialBoard(gameId, attempt.seed);
    const result: AnticheatResult = {
      won: board !== null && trialEnd(board) === 'won',
      timeMs: (log.at(-1)?.[1] ?? attempt.started_at) - attempt.started_at,
    };
    const score = board ? trialScore(board) : undefined;
    if (score !== undefined) result.score = score;
    const mode = attempt.mode === 'solo' ? 'solo' : 'room';
    const attemptId = `${meta.id}.${attempt.round}.${attempt.player_id}`;
    const review = await checkAttempt(this.env, {
      version: 1,
      roomId: meta.id,
      gameId,
      mode,
      playerId: attempt.player_id,
      attemptId,
      seed: attempt.seed,
      startedAt: attempt.started_at,
      moves: log.map(([code, at, clientTime]) => toAnticheatMove(decodeTrialMove(gameId, code), at, clientTime)),
      result,
    });
    this.storeReview(attemptId, attempt.player_id, attempt.round, review);
    // A rejected attempt shows as void in the list, so everyone needs the new state.
    if (review.response.verdict === 'reject') await this.enqueue(() => this.broadcast());
    try {
      await onAttemptFinished(this.env, {
        attemptId,
        roomId: meta.id,
        playerId: attempt.player_id,
        gameId,
        mode,
        seed: attempt.seed,
        startedAt: attempt.started_at,
        ticket: attempt.ticket,
        result,
        verdict: review.response.verdict,
        source: review.source,
      });
    } catch (error) {
      console.error('onAttemptFinished failed', error);
    }
  }

  private recover(meta: RoomMeta): void {
    if (this.recovered) return;
    this.recovered = true;
    if (this.coldStart) {
      this.creditDowntime();
      this.updateKnockout((state) => renewStarts(state, this.liveMatches(), Date.now()));
      this.holdRacePlaces();
    }
    this.recoverReviews(meta);
  }

  // A room evicted while a review was in flight lost it: review again, once per wake, what ended without a verdict.
  private recoverReviews(meta: RoomMeta): void {
    const missing = this.sql<AttemptRow>(
      `SELECT * FROM attempts a WHERE a.status != 'playing'
       AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.round = a.round AND r.player_id = a.player_id)`,
    );
    for (const attempt of missing) this.ctx.waitUntil(this.reviewAttempt(meta, attempt));
    const duels = this.sql<DuelRow>(
      'SELECT * FROM duels d WHERE d.outcome IS NOT NULL AND (SELECT COUNT(*) FROM reviews r WHERE r.round = d.round) < 2',
    );
    for (const duel of duels) this.ctx.waitUntil(this.reviewDuel(meta, duel));
  }

  private storeReview(attemptId: string, playerId: string, round: number, review: Review): void {
    this.sql(
      'INSERT OR REPLACE INTO reviews (attempt_id, player_id, round, verdict, reasons, source, at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      attemptId,
      playerId,
      round,
      review.response.verdict,
      JSON.stringify(review.response.reasons),
      review.source,
      Date.now(),
    );
    if (review.response.verdict === 'reject') this.records = null;
  }

  private onlinePlayers(): Set<string> {
    return new Set(
      this.openSockets()
        .map((ws) => this.tagOf(ws)?.playerId)
        .filter((id): id is string => typeof id === 'string'),
    );
  }

  private allOnline(players: readonly (string | null)[]): boolean {
    const online = this.onlinePlayers();
    return players.every((id) => id !== null && online.has(id));
  }

  private playerCount(): number {
    return this.sql<{ n: number }>('SELECT COUNT(*) AS n FROM players')[0]?.n ?? 0;
  }

  private hostId(): string | null {
    const online = this.onlinePlayers();
    const ids = this.sql<{ id: string }>('SELECT id FROM players ORDER BY joined_at, id');
    return ids.find((p) => online.has(p.id))?.id ?? null;
  }

  private attempts(round: number): AttemptRow[] {
    return this.sql<AttemptRow>('SELECT * FROM attempts WHERE round = ? ORDER BY started_at, player_id', round);
  }

  private attempt(round: number, playerId: string): AttemptRow | undefined {
    return this.sql<AttemptRow>('SELECT * FROM attempts WHERE round = ? AND player_id = ?', round, playerId)[0];
  }

  private pendingByPlayer(round: number): Map<string, LogEntry[]> {
    const pending = new Map<string, LogEntry[]>();
    for (const ws of this.openSockets()) {
      const tag = this.tagOf(ws);
      if (!tag?.pending || tag.pending.round !== round) continue;
      pending.set(tag.playerId, [...(pending.get(tag.playerId) ?? []), ...tag.pending.entries]);
    }
    for (const entries of pending.values()) entries.sort((a, b) => a[1] - b[1]);
    return pending;
  }

  private logOf(attempt: AttemptRow, pending: Map<string, LogEntry[]>): LogEntry[] {
    return [...parseLog(attempt.log), ...(pending.get(attempt.player_id) ?? [])];
  }

  private pruneAbsentPlayers(): void {
    const duel = this.duel(this.game().round);
    const keep = new Set([
      ...this.onlinePlayers(),
      ...this.seats().filter((id): id is string => id !== null),
      ...this.attempts(this.game().round).map((a) => a.player_id),
      ...(duel ? playersOf(duel) : []),
      ...entrantsOf(this.game()),
    ]);
    const absent = this.sql<{ id: string }>('SELECT id FROM players').filter((p) => !keep.has(p.id));
    for (const { id } of absent) this.sql('DELETE FROM players WHERE id = ?', id);
    this.records = null;
  }

  private snapshot(): Snapshot {
    const meta = this.meta();
    const game = this.game();
    const online = this.onlinePlayers();
    const rows = this.sql<PlayerRow>('SELECT id, name FROM players ORDER BY joined_at, id');
    const players = rows.map((p) => ({ id: p.id, name: p.name, online: online.has(p.id) }));
    const boards = new Map<string, TrialBoard>();
    const state: PublicState = {
      code: meta?.code ?? '',
      mode: meta?.mode ?? 'room',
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
      duel: isDuelGame(game.gameId) && !knockoutOf(game) ? this.publicDuel({ round: game.round, players: seatPair(this.seats()) }, game.gameId) : null,
      competition: game.competition ? publicCompetition(game, this.runningDuels().map((duel) => duel.round)) : null,
      teams: knownTeams(this.teams(), new Set(rows.map((p) => p.id))),
    };
    return { state, game, boards, duels: new Map() };
  }

  // What one player gets: their own board in a trial and, in a knockout, the game they play or watch.
  private stateFor({ state, game, boards, duels }: Snapshot, { playerId, watch }: SocketTag): PublicState {
    if (state.trial) {
      const { size, records } = state.trial;
      return { ...state, trial: { ...state.trial, mine: boards.get(playerId) ?? null, records: marksFor(records, size, playerId) } };
    }
    if (state.competition?.format !== 'knockout' || !isDuelGame(game.gameId)) return state;
    const match = viewedMatch(game, playerId, watch);
    const table = match === null ? null : matchTable(game, match);
    if (!table) return state;
    const duel = duels.get(table.round) ?? this.publicDuel(table, game.gameId);
    duels.set(table.round, duel);
    return { ...state, duel, competition: { ...state.competition, match } };
  }

  private publicDuel({ round, players }: Table, gameId: DuelGameId): PublicDuel {
    const duel = this.duel(round);
    if (!duel) return waitingDuel(round, gameId, players, clockLimit(this.env, gameId));
    const log = this.duelLog(duel);
    return publicDuel(duel, log, this.positionOf(duel, log), this.offerOf(duel, log.length), Date.now());
  }

  private publicTrial(game: GameRecord, gameId: TrialGameId, boards: Map<string, TrialBoard>): PublicTrial {
    const voided = new Set(
      this.sql<{ player_id: string }>("SELECT player_id FROM reviews WHERE round = ? AND verdict = 'reject'", game.round).map((r) => r.player_id),
    );
    const pending = this.pendingByPlayer(game.round);
    const attempts = this.attempts(game.round).map((row): PublicAttempt => {
      const log = this.logOf(row, pending);
      const board = this.replayed(gameId, row, log);
      boards.set(row.player_id, board);
      const { done, total } = trialProgress(board);
      return {
        playerId: row.player_id,
        status: row.status as AttemptStatus,
        startedAt: row.started_at,
        timeMs: row.status === 'playing' ? null : (log.at(-1)?.[1] ?? row.started_at) - row.started_at,
        done,
        total,
        ...trialReach(board),
        voided: voided.has(row.player_id),
        ranked: row.ticket !== null,
      };
    });
    const size = (game.seed ? newTrialBoard(gameId, game.seed)?.size : undefined) ?? 0;
    return { game: gameId, round: game.round, size, attempts, mine: null, records: this.meta()?.mode === 'solo' ? [] : this.recordsOf(gameId) };
  }

  // Read from the attempts once and kept until one ends or is rejected.
  private recordsOf(game: TrialGameId): SizeMarks[] {
    if (this.records?.game === game) return this.records.marks;
    const attempts = this.sql<AttemptRow>(
      `SELECT * FROM attempts WHERE game = ? AND status != 'playing' AND player_id IN (SELECT id FROM players)`,
      game,
    );
    const rejected = new Set(
      this.sql<{ round: number; player_id: string }>("SELECT round, player_id FROM reviews WHERE verdict = 'reject'").map((r) => `${r.round}:${r.player_id}`),
    );
    const marks = groupMarks(game, attempts.filter((a) => !rejected.has(`${a.round}:${a.player_id}`)));
    this.records = { game, marks };
    return marks;
  }

  // Replaying every log on every broadcast grows with the room; a board only changes when its log grows.
  private replayed(gameId: TrialGameId, row: AttemptRow, log: LogEntry[]): TrialBoard {
    const key = `${row.round}:${row.player_id}:${log.length}`;
    const cached = this.boards.get(key);
    if (cached) return cached;
    const board = replayTrial(gameId, row.seed, log.map((e) => e[0])) ?? (newTrialBoard(gameId, row.seed) as TrialBoard);
    for (const old of this.boards.keys()) if (old.startsWith(`${row.round}:${row.player_id}:`) || !old.startsWith(`${row.round}:`)) this.boards.delete(old);
    this.boards.set(key, board);
    return board;
  }

  // With a match, only whoever plays or watches it gets the new state.
  private broadcast(except?: WebSocket, match: number | null = null, snapshot = this.snapshot()): void {
    for (const ws of this.openSockets()) {
      const tag = this.tagOf(ws);
      if (ws === except || !tag) continue;
      if (match !== null && viewedMatch(snapshot.game, tag.playerId, tag.watch) !== match) continue;
      this.send(ws, { t: 'state', state: this.stateFor(snapshot, tag) });
    }
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN);
  }

  private tagOf(ws: WebSocket): SocketTag | null {
    return ws.deserializeAttachment() as SocketTag | null;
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

  private sql<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): T[] {
    const cursor = this.ctx.storage.sql.exec<T>(query, ...bindings);
    const rows = cursor.toArray();
    this.rowsWritten += cursor.rowsWritten;
    return rows;
  }

  private put<T>(key: string, value: T): void {
    this.ctx.storage.kv.put<T>(key, value);
    this.rowsWritten += 1;
  }

  private meta(): RoomMeta | undefined {
    return this.ctx.storage.kv.get<RoomMeta>('meta');
  }

  private seats(): (string | null)[] {
    return this.ctx.storage.kv.get<(string | null)[]>('seats') ?? Array<string | null>(SEATS).fill(null);
  }

  private teams(): Team[] | null {
    return this.ctx.storage.kv.get<Team[] | null>('teams') ?? null;
  }

  private game(): GameRecord {
    const stored = this.ctx.storage.kv.get<Partial<GameRecord>>('game');
    return stored ? { ...newGame(1, THREE_IN_A_ROW_ID), ...stored } : newGame(1, THREE_IN_A_ROW_ID);
  }

  private refuseFull(ws: WebSocket): void {
    this.fail(ws, 'room-full');
    ws.close(CLOSE_ROOM_FULL, 'Room full');
  }

  private markAway(playerId: string): void {
    if (this.onlinePlayers().has(playerId)) return;
    const playing = this.attempt(this.game().round, playerId)?.status === 'playing';
    if (!playing && !this.seats().includes(playerId) && !this.runningDuelOf(playerId) && !this.stillToRace(playerId)) return;
    this.put(`away:${playerId}`, Date.now());
  }

  private clearAway(playerId: string): void {
    if (this.ctx.storage.kv.get(`away:${playerId}`) === undefined) return;
    this.ctx.storage.kv.delete(`away:${playerId}`);
    this.rowsWritten += 1;
  }

  private awayLongEnough(playerId: string): boolean {
    const since = this.ctx.storage.kv.get<number>(`away:${playerId}`);
    const grace = Number(this.env.SEAT_GRACE_MS ?? DEFAULT_SEAT_GRACE_MS);
    return since === undefined || Date.now() - since >= grace;
  }

  private async touch(): Promise<void> {
    const now = Date.now();
    // The class field is lost when the room hibernates; reading the alarm avoids rewriting the same one.
    if (this.alarmAt === 0) this.alarmAt = (await this.ctx.storage.getAlarm()) ?? 0;
    if (now + IDLE_TTL_MS - this.alarmAt < ALARM_SLACK_MS) return;
    this.alarmAt = now + IDLE_TTL_MS;
    await this.ctx.storage.setAlarm(this.alarmAt);
    this.rowsWritten += 1;
  }
}

// A new round never repeats the board just played.
function nextGame(game: GameRecord, gameId: GameId, size?: number): GameRecord {
  let next = newGame(game.round + 1, gameId, size);
  while (next.seed !== null && next.seed === game.seed) next = newGame(game.round + 1, gameId, size);
  return next;
}

function newGame(round: number, gameId: GameId, size?: number): GameRecord {
  const seed = isTrialGame(gameId) ? randomTrialSeed(gameId, size) : null;
  return { round, gameId, seed, board: initialBoard(), moves: 0, log: [], startedAt: Date.now(), lastMoveAt: null };
}

function seatPair([first, second]: readonly (string | null)[]): Table['players'] {
  return [first ?? null, second ?? null];
}

function resignation(duel: DuelRow, playerId: string): DuelOutcome {
  return { kind: 'win', seat: duel.first_id === playerId ? 1 : 0, reason: 'resign' };
}
