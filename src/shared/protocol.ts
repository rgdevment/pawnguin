import type { Mark as BestMark } from './boards';
import type { KnockoutState } from './competition/knockout';
import { MAX_TEAMS, MIN_TEAMS, TEAM_IDS, type Team, type TeamId } from './competition/teams';
import { DUEL_GAME_IDS, isDuelGame, type DuelGameId, type DuelOutcome, type PublicDuelBoard } from './games/duels';
import { KNIGHT_TOUR_ID } from './games/knight-tour';
import { MAGIC_SQUARE_ID } from './games/magic-square';
import { isTrialGame, type TrialBoard, type TrialGameId } from './games/trials';
import type { PlayerResult, Seat } from './games/two-player';

export const MAX_MESSAGE_BYTES = 2048;
export const MAX_NAME_LENGTH = 24;
export const MAX_TICKET_LENGTH = 512;

// No 0/O or 1/I: codes are read aloud and typed on phones.
export const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const CODE_LENGTH = 4;
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{${CODE_LENGTH}}$`);

export function normalizeCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  return CODE_PATTERN.test(code) ? code : null;
}

export function cleanName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (name.length === 0) return null;
  return Array.from(name).slice(0, MAX_NAME_LENGTH).join('');
}

export const THREE_IN_A_ROW_ID = 'three-in-a-row';
export type GameId = typeof THREE_IN_A_ROW_ID | TrialGameId | DuelGameId;
export const GAME_IDS: readonly GameId[] = [KNIGHT_TOUR_ID, MAGIC_SQUARE_ID, ...DUEL_GAME_IDS, THREE_IN_A_ROW_ID];

export type RoomMode = 'room' | 'solo';
export type CompetitionFormat = 'race' | 'knockout';

export function formatFor(game: GameId): CompetitionFormat | null {
  if (isTrialGame(game)) return 'race';
  return isDuelGame(game) ? 'knockout' : null;
}

export type ClientMessage =
  | { t: 'hello'; name: string; token?: string }
  | { t: 'sit' }
  | { t: 'stand' }
  // `round` is the game for two it was made in.
  | { t: 'move'; move: unknown; clientTime?: number; round?: number }
  | { t: 'reset' }
  | { t: 'pick'; game: GameId }
  | { t: 'start'; ticket?: string; game?: TrialGameId; size?: number }
  | { t: 'quit' }
  | { t: 'draw' }
  | { t: 'flag' }
  | { t: 'compete'; game: GameId }
  | { t: 'close' }
  | { t: 'withdraw' }
  | { t: 'watch'; match: number }
  // How many teams the room plays in; 0 for none.
  | { t: 'teams'; count: number }
  | { t: 'team'; team: TeamId | null }
  | { t: 'deal' };

export type Mark = 0 | 1;
export type Outcome = { kind: 'win'; seat: Mark; line: readonly number[] } | { kind: 'draw' };

export interface PublicPlayer {
  id: string;
  name: string;
  online: boolean;
}

export interface PublicBoard {
  round: number;
  cells: (Mark | null)[];
  turn: Mark;
  outcome: Outcome | null;
  moves: number;
  lastMoveAt: number | null;
}

export type AttemptStatus = 'playing' | 'won' | 'stuck' | 'quit';

export interface PublicAttempt {
  playerId: string;
  status: AttemptStatus;
  startedAt: number;
  timeMs: number | null;
  done: number;
  total: number;
  // What a race ranks by: squares visited, or lines that add up.
  reach: number;
  goal: number;
  voided: boolean;
  ranked: boolean;
}

// A player's best attempt in this room on a board of one size.
export interface GroupMark extends BestMark {
  playerId: string;
  place: number;
}

export interface SizeMarks {
  size: number;
  marks: GroupMark[];
}

export interface PublicTrial {
  game: TrialGameId;
  round: number;
  size: number;
  attempts: PublicAttempt[];
  mine: TrialBoard | null;
  // The best marks of the room in this game: everyone's on this size; on the others, the leader's and the player's own.
  records: SizeMarks[];
}

// Before the first move `players` are the seats; from then on, whoever started the game.
export interface PublicDuel {
  round: number;
  players: readonly [string | null, string | null];
  board: PublicDuelBoard;
  plies: number;
  recent: string[];
  // Time left at the state's `now`; while running, it goes down for the seat to move.
  clock: { limitMs: number; leftMs: readonly [number, number]; running: boolean };
  drawOffer: Seat | null;
  outcome: DuelOutcome | null;
  results: readonly PlayerResult[] | null;
}

// `teams` are the ones it opened with, when it is played in teams.
export type PublicCompetition =
  | { format: 'race'; entrants: string[]; closed: boolean; teams?: Team[] }
  // `live` are the matches being played and `match` the one whose game goes in `duel` for this player.
  | { format: 'knockout'; state: KnockoutState; live: number[]; match: number | null; teams?: Team[] };

export interface PublicState {
  code: string;
  mode: RoomMode;
  now: number;
  host: string | null;
  game: GameId;
  players: PublicPlayer[];
  seats: (string | null)[];
  board: PublicBoard | null;
  trial: PublicTrial | null;
  duel: PublicDuel | null;
  competition: PublicCompetition | null;
  // The teams being made up for the next competition.
  teams: Team[] | null;
}

export type RejectReason =
  | 'not-seated'
  | 'not-your-turn'
  | 'occupied'
  | 'game-over'
  | 'bad-move'
  | 'no-free-seat'
  | 'waiting-for-players'
  | 'seat-held'
  | 'game-in-progress'
  | 'not-host'
  | 'no-attempt'
  | 'already-played'
  | 'fixed-cell'
  | 'move-limit'
  | 'too-soon'
  | 'must-capture'
  | 'not-started'
  | 'too-few-players'
  | 'no-match'
  | 'not-in-competition'
  | 'competition-over'
  | 'no-team'
  | 'too-few-teams';

export type ErrorReason = 'bad-message' | 'too-large' | 'hello-first' | 'bad-name' | 'room-full' | 'rate-limited';

export type ServerMessage =
  | { t: 'welcome'; you: { id: string; name: string }; token: string; state: PublicState }
  | { t: 'state'; state: PublicState }
  | { t: 'rejected'; reason: RejectReason }
  | { t: 'error'; reason: ErrorReason };

export function parseClientMessage(raw: string | ArrayBuffer): ClientMessage | null {
  if (typeof raw !== 'string') return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const msg = data as Record<string, unknown>;
  switch (msg['t']) {
    case 'hello': {
      if (typeof msg['name'] !== 'string') return null;
      const token = msg['token'];
      if (token === undefined) return { t: 'hello', name: msg['name'] };
      if (typeof token !== 'string' || token.length > 128) return null;
      return { t: 'hello', name: msg['name'], token };
    }
    case 'sit':
    case 'stand':
    case 'reset':
    case 'quit':
    case 'draw':
    case 'flag':
    case 'close':
    case 'withdraw':
    case 'deal':
      return { t: msg['t'] };
    case 'start': {
      const { ticket, game, size } = msg;
      const start: Extract<ClientMessage, { t: 'start' }> = { t: 'start' };
      if (ticket !== undefined) {
        if (typeof ticket !== 'string' || ticket.length === 0 || ticket.length > MAX_TICKET_LENGTH) return null;
        start.ticket = ticket;
      }
      if (game !== undefined) {
        if (!isTrialGame(game)) return null;
        start.game = game;
      }
      if (size !== undefined) {
        if (!Number.isInteger(size) || (size as number) < 3 || (size as number) > 8) return null;
        start.size = size as number;
      }
      return start;
    }
    case 'compete': {
      const game = msg['game'];
      return GAME_IDS.includes(game as GameId) && formatFor(game as GameId) ? { t: 'compete', game: game as GameId } : null;
    }
    case 'watch': {
      const match = msg['match'];
      return typeof match === 'number' && Number.isInteger(match) && match >= 0 ? { t: 'watch', match } : null;
    }
    case 'teams': {
      const count = msg['count'];
      const valid = typeof count === 'number' && Number.isInteger(count) && (count === 0 || (count >= MIN_TEAMS && count <= MAX_TEAMS));
      return valid ? { t: 'teams', count } : null;
    }
    case 'team': {
      const team = msg['team'];
      return team === null || TEAM_IDS.includes(team as TeamId) ? { t: 'team', team: team as TeamId | null } : null;
    }
    case 'pick': {
      const game = msg['game'];
      return GAME_IDS.includes(game as GameId) ? { t: 'pick', game: game as GameId } : null;
    }
    case 'move': {
      const { move, clientTime, round } = msg;
      const parsed: Extract<ClientMessage, { t: 'move' }> = { t: 'move', move };
      if (typeof clientTime === 'number' && Number.isSafeInteger(clientTime) && clientTime > 0) parsed.clientTime = clientTime;
      if (round !== undefined) {
        if (typeof round !== 'number' || !Number.isSafeInteger(round)) return null;
        parsed.round = round;
      }
      return parsed;
    }
    default:
      return null;
  }
}
