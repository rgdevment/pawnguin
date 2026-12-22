import * as checkers from './checkers';
import * as chess from './chess';
import { otherSeat, thinkingTimes, type Seat, type TwoPlayerOutcome } from './two-player';

export type DuelGameId = typeof checkers.GAME_ID | typeof chess.GAME_ID;
export const DUEL_GAME_IDS: readonly DuelGameId[] = [checkers.GAME_ID, chess.GAME_ID];

const MINUTE_MS = 60_000;
export const DUEL_CLOCK_MS: Record<DuelGameId, number> = { checkers: 5 * MINUTE_MS, chess: 10 * MINUTE_MS };

export type DuelReason = checkers.CheckersReason | chess.ChessReason | 'resign' | 'agreement' | 'time';
export type DuelOutcome = TwoPlayerOutcome<DuelReason>;
export type DuelRejectReason = checkers.CheckersRejectReason | chess.ChessRejectReason;

export type DuelBoard =
  | { game: typeof checkers.GAME_ID; state: checkers.CheckersState }
  | { game: typeof chess.GAME_ID; state: chess.ChessState };

export type PublicDuelBoard =
  | { game: typeof checkers.GAME_ID; state: checkers.PublicCheckers }
  | { game: typeof chess.GAME_ID; state: chess.PublicChess };

// `notes` holds every move as players read it: SAN in chess, the squares in checkers.
export interface DuelPosition {
  board: DuelBoard;
  notes: string[];
}

export type DuelMoveVerdict = { ok: true; position: DuelPosition; code: string } | { ok: false; reason: DuelRejectReason };

export function isDuelGame(game: unknown): game is DuelGameId {
  return DUEL_GAME_IDS.includes(game as DuelGameId);
}

export function newDuel(game: DuelGameId): DuelPosition {
  const board: DuelBoard = game === checkers.GAME_ID ? { game, state: checkers.initialBoard() } : { game, state: chess.initialBoard() };
  return { board, notes: [] };
}

export function applyDuelMove({ board, notes }: DuelPosition, seat: Seat, raw: unknown): DuelMoveVerdict {
  if (board.game === checkers.GAME_ID) {
    const move = checkers.parseMove(raw);
    if (!move) return { ok: false, reason: 'bad-move' };
    const verdict = checkers.applyMove(board.state, seat, move);
    if (!verdict.ok) return verdict;
    return { ok: true, code: verdict.move, position: { board: { game: board.game, state: verdict.state }, notes: [...notes, verdict.move] } };
  }
  const move = chess.parseMove(raw);
  if (!move) return { ok: false, reason: 'bad-move' };
  const verdict = chess.applyMove(board.state, seat, move);
  if (!verdict.ok) return verdict;
  return { ok: true, code: verdict.move, position: { board: { game: board.game, state: verdict.state }, notes: [...notes, verdict.san] } };
}

export function replayDuel(game: DuelGameId, codes: readonly string[]): DuelPosition {
  let position = newDuel(game);
  for (const code of codes) {
    const verdict = applyDuelMove(position, position.board.state.turn, code);
    if (!verdict.ok) break;
    position = verdict.position;
  }
  return position;
}

export function publicDuelBoard(board: DuelBoard): PublicDuelBoard {
  return board.game === checkers.GAME_ID
    ? { game: board.game, state: checkers.publicCheckers(board.state) }
    : { game: board.game, state: chess.publicChess(board.state) };
}

// Whoever runs out of time loses, unless the rival has a bare king and could never checkmate.
export function timeoutOutcome(board: DuelBoard): DuelOutcome {
  const rival = otherSeat(board.state.turn);
  if (board.game === chess.GAME_ID && !chess.hasMoreThanKing(board.state.board, rival)) return { kind: 'draw', reason: 'time' };
  return { kind: 'win', seat: rival, reason: 'time' };
}

export interface DuelTiming {
  startedAt: number;
  limitMs: number;
  // Time given back to each seat for a stretch in which the room was down.
  credit: readonly [number, number];
  moveTimes: readonly number[];
}

export interface DuelClock {
  spentMs: [number, number];
  leftMs: [number, number];
  deadline: number;
}

// The clock starts with the first move, so that move is free; `at` is now, or the end of a finished game.
export function duelClock({ startedAt, limitMs, credit, moveTimes }: DuelTiming, at: number): DuelClock {
  const turn: Seat = moveTimes.length % 2 === 0 ? 0 : 1;
  const lastMoveAt = moveTimes.at(-1) ?? startedAt;
  const thought = thinkingTimes(startedAt, moveTimes);
  const deadline = lastMoveAt + limitMs - thought[turn] + credit[turn];
  thought[turn] += Math.max(0, at - lastMoveAt);
  const spentMs: [number, number] = [Math.max(0, thought[0] - credit[0]), Math.max(0, thought[1] - credit[1])];
  const leftMs: [number, number] = [Math.max(0, limitMs - spentMs[0]), Math.max(0, limitMs - spentMs[1])];
  return { spentMs, leftMs, deadline };
}
