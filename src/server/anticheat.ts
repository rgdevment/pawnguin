import type { RejectReason } from '../shared/protocol';

export interface Attempt {
  room: string;
  seq: number;
  game: string;
  round: number;
  playerId: string;
  move: unknown;
  at: number;
  rules: { ok: true } | { ok: false; reason: RejectReason };
}

export type AnticheatVerdict = { allow: true } | { allow: false; reason: string };

export interface Anticheat {
  review(attempt: Attempt): Promise<AnticheatVerdict>;
}

export type ReviewSource = 'none' | 'service' | 'unavailable';

export interface ReviewResult {
  verdict: AnticheatVerdict;
  source: ReviewSource;
}

export const acceptAll: Anticheat = {
  review: () => Promise.resolve({ allow: true }),
};

export interface AnticheatEnv {
  ANTICHEAT?: Anticheat;
}

export async function reviewAttempt(env: AnticheatEnv, attempt: Attempt): Promise<ReviewResult> {
  const service = env.ANTICHEAT;
  if (!service) return { verdict: await acceptAll.review(attempt), source: 'none' };
  try {
    const verdict = normalizeVerdict(await service.review(attempt));
    if (verdict) return { verdict, source: 'service' };
    console.error('anticheat answered with an unknown verdict');
  } catch (error) {
    console.error('anticheat unavailable', error);
  }
  // Fail open: the site keeps working when the private anticheat is down, and the attempt stays flagged.
  return { verdict: { allow: true }, source: 'unavailable' };
}

function normalizeVerdict(value: unknown): AnticheatVerdict | null {
  if (typeof value !== 'object' || value === null) return null;
  const { allow, reason } = value as { allow?: unknown; reason?: unknown };
  if (allow === true) return { allow: true };
  if (allow === false) return { allow: false, reason: typeof reason === 'string' ? reason.slice(0, 200) : 'denied' };
  return null;
}
