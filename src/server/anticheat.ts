import {
  ANTICHEAT_TIMEOUT_MS,
  EMPTY_ANTICHEAT_RESPONSE,
  type AnticheatRequest,
  type AnticheatResponse,
} from '../anticheat/contract';

export interface AnticheatEnv {
  ANTICHEAT?: Fetcher;
}

export type ReviewSource = 'none' | 'service' | 'fallback';

export interface Review {
  response: AnticheatResponse;
  source: ReviewSource;
}

const MAX_REASONS = 20;
const MAX_REASON_LENGTH = 200;

export async function checkAttempt(
  env: AnticheatEnv,
  request: AnticheatRequest,
  timeoutMs = ANTICHEAT_TIMEOUT_MS,
): Promise<Review> {
  const service = env.ANTICHEAT;
  if (!service) return { response: EMPTY_ANTICHEAT_RESPONSE, source: 'none' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await service.fetch('https://anticheat/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: controller.signal,
    });
    const response = parseResponse(await res.json().catch(() => null));
    if (response) return { response, source: 'service' };
    console.error('anticheat answered without a valid verdict', res.status);
  } catch (error) {
    console.error('anticheat unavailable', error);
  } finally {
    clearTimeout(timer);
  }
  // Never block a game: a missing, slow or broken anticheat falls back to the empty verdict.
  return { response: EMPTY_ANTICHEAT_RESPONSE, source: 'fallback' };
}

export function parseResponse(value: unknown): AnticheatResponse | null {
  if (typeof value !== 'object' || value === null) return null;
  const { verdict, reasons } = value as { verdict?: unknown; reasons?: unknown };
  if (verdict !== 'ok' && verdict !== 'suspect' && verdict !== 'reject') return null;
  if (!Array.isArray(reasons) || !reasons.every((r) => typeof r === 'string')) return null;
  return {
    verdict,
    reasons: (reasons as string[]).slice(0, MAX_REASONS).map((r) => r.slice(0, MAX_REASON_LENGTH)),
  };
}
