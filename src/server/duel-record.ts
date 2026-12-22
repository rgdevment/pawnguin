import type { AnticheatRequest, AnticheatResult } from '../anticheat/contract';
import {
  DUEL_CLOCK_MS,
  duelClock,
  newDuel,
  publicDuelBoard,
  type DuelClock,
  type DuelGameId,
  type DuelOutcome,
  type DuelPosition,
} from '../shared/games/duels';
import { otherSeat, playerResults, resultOf, type PlayerResult, type Seat } from '../shared/games/two-player';
import type { PublicDuel } from '../shared/protocol';
import { toAnticheatMove, type LogEntry } from './move-log';

const RECENT_NOTES = 6;

// Shortens both clocks in local runs and tests (`--var DUEL_CLOCK_MS:5000`).
export interface DuelEnv {
  DUEL_CLOCK_MS?: string;
}

export interface DuelRow extends Record<string, SqlStorageValue> {
  round: number;
  game: string;
  first_id: string;
  second_id: string;
  started_at: number;
  limit_ms: number;
  first_credit_ms: number;
  second_credit_ms: number;
  log: string;
  rejected: number;
  ended_at: number | null;
  outcome: string | null;
}

export const DUELS_TABLE = `
  CREATE TABLE IF NOT EXISTS duels (
    round INTEGER PRIMARY KEY,
    game TEXT NOT NULL,
    first_id TEXT NOT NULL,
    second_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    limit_ms INTEGER NOT NULL,
    first_credit_ms INTEGER NOT NULL DEFAULT 0,
    second_credit_ms INTEGER NOT NULL DEFAULT 0,
    log TEXT NOT NULL,
    rejected INTEGER NOT NULL,
    ended_at INTEGER,
    outcome TEXT
  );
`;

// An offer stands until the rival makes a move: `until` is the last ply count at which it can be accepted.
export interface DrawOffer {
  round: number;
  until: number;
}

export function clockLimit(env: DuelEnv, game: DuelGameId): number {
  const override = Number(env.DUEL_CLOCK_MS);
  return override > 0 ? override : DUEL_CLOCK_MS[game];
}

export function playersOf(duel: DuelRow): [string, string] {
  return [duel.first_id, duel.second_id];
}

export function duelOutcome(duel: DuelRow): DuelOutcome | null {
  return duel.outcome === null ? null : (JSON.parse(duel.outcome) as DuelOutcome);
}

export function turnAt(plies: number): Seat {
  return plies % 2 === 0 ? 0 : 1;
}

export function newOffer(round: number, plies: number, seat: Seat): DrawOffer {
  return { round, until: turnAt(plies) === seat ? plies + 1 : plies };
}

export function clockOf(duel: DuelRow, log: readonly LogEntry[], now: number): DuelClock {
  return duelClock(
    {
      startedAt: duel.started_at,
      limitMs: duel.limit_ms,
      credit: [duel.first_credit_ms, duel.second_credit_ms],
      moveTimes: log.map((entry) => entry[1]),
    },
    duel.ended_at ?? now,
  );
}

export function resultsOf(duel: DuelRow, outcome: DuelOutcome, clock: DuelClock): [PlayerResult, PlayerResult] {
  return playerResults(outcome, playersOf(duel), clock.spentMs);
}

export function publicDuel(duel: DuelRow, log: readonly LogEntry[], position: DuelPosition, drawOffer: Seat | null, now: number): PublicDuel {
  const outcome = duelOutcome(duel);
  const clock = clockOf(duel, log, now);
  return {
    round: duel.round,
    players: playersOf(duel),
    board: publicDuelBoard(position.board),
    plies: position.notes.length,
    recent: position.notes.slice(-RECENT_NOTES),
    clock: { limitMs: duel.limit_ms, leftMs: clock.leftMs, running: outcome === null },
    drawOffer: outcome === null ? drawOffer : null,
    outcome,
    results: outcome && resultsOf(duel, outcome, clock),
  };
}

export function waitingDuel(round: number, game: DuelGameId, seats: readonly (string | null)[], limitMs: number): PublicDuel {
  return {
    round,
    players: [seats[0] ?? null, seats[1] ?? null],
    board: publicDuelBoard(newDuel(game).board),
    plies: 0,
    recent: [],
    clock: { limitMs, leftMs: [limitMs, limitMs], running: false },
    drawOffer: null,
    outcome: null,
    results: null,
  };
}

export function anticheatRequests(roomId: string, duel: DuelRow, outcome: DuelOutcome, log: readonly LogEntry[]): AnticheatRequest[] {
  return playersOf(duel).map((playerId, index) => {
    const seat: Seat = index === 0 ? 0 : 1;
    const moves = log.flatMap(([move, at, clientTime], ply) => (turnAt(ply) === seat ? [toAnticheatMove({ ply, move }, at, clientTime)] : []));
    const kind = resultOf(outcome, seat);
    const result: AnticheatResult = { won: kind === 'win', timeMs: (moves.at(-1)?.serverTime ?? duel.started_at) - duel.started_at };
    if (kind === 'draw') result.draw = true;
    return {
      version: 1,
      roomId,
      gameId: duel.game,
      mode: 'room',
      playerId,
      attemptId: `${roomId}.${duel.round}.${playerId}`,
      startedAt: duel.started_at,
      moves,
      result,
    };
  });
}

export function drawAccepted(offeredBy: Seat | null, seat: Seat): boolean {
  return offeredBy === otherSeat(seat);
}
