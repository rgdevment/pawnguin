import type { AnticheatMode, AnticheatResult, AnticheatVerdict } from '../../anticheat/contract';
import type { ReviewSource } from '../anticheat';
import type { RankingEnv } from '../ranking-env';
import { boardKey, markFrom } from '../../shared/boards';
import { readTicket, startedInWindow } from './ticket';
import { worstVerdict } from './verdicts';

export interface FinishedAttempt {
  result: AnticheatResult;
  verdict: AnticheatVerdict;
  source: ReviewSource;
  mode: AnticheatMode;
  attemptId: string;
  playerId: string;
  gameId: string;
  seed: string | null;
  startedAt: number;
  ticket: string | null;
}

export async function onAttemptFinished(env: RankingEnv, attempt: FinishedAttempt): Promise<number> {
  if (!attempt.ticket || !env.ACCOUNT_SECRET) return 0;
  const ticket = await readTicket(env.ACCOUNT_SECRET, attempt.ticket);
  const board = boardKey(attempt.gameId, attempt.seed);
  const mark = markFrom(attempt.result);
  if (!ticket || ticket.game !== attempt.gameId || !board || !mark) return 0;

  const verdict = worstVerdict(
    attempt.verdict,
    ticket.automated ? 'reject' : 'ok',
    attempt.source === 'service' ? 'ok' : 'suspect',
  );
  if (verdict === 'reject') return 0;
  const now = Date.now();
  const ranked =
    attempt.mode === 'solo' &&
    startedInWindow(ticket, attempt.startedAt) &&
    (await env.LEADERBOARDS.getByName(nonceRegistry(ticket.game)).claimNonce(ticket.nonce, attempt.attemptId, now));
  const { written } = await env.LEADERBOARDS.getByName(board).finish({
    handle: ticket.handle,
    attemptId: attempt.attemptId,
    mark,
    verdict,
    ranked,
    nonce: ticket.nonce,
    at: now,
  });
  return written;
}

// One registry per game, not per board, so a ticket ranks a single attempt across every board size.
function nonceRegistry(game: string): string {
  return `nonces:${game}`;
}
