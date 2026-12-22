import type { AnticheatMode, AnticheatResult, AnticheatVerdict } from '../../anticheat/contract';
import type { TrialGameId } from '../../shared/games/trials';
import type { ReviewSource } from '../anticheat';
import { recordAttempt } from '../records/hook';

export interface FinishedAttempt {
  attemptId: string;
  roomId: string;
  playerId: string;
  gameId: TrialGameId;
  mode: AnticheatMode;
  seed: string;
  startedAt: number;
  ticket: string | null;
  result: AnticheatResult;
  verdict: AnticheatVerdict;
  source: ReviewSource;
}

// Runs after the verdict is stored, and may run again for the same attempt after a restart: be idempotent by attemptId.
export async function onAttemptFinished(env: Env, attempt: FinishedAttempt): Promise<void> {
  await recordAttempt(env, attempt);
}
