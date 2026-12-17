const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const VERIFY_TIMEOUT_MS = 5000;
const MAX_TOKEN_LENGTH = 2048;

// Cloudflare's published test secrets accept only its dummy token, so they are answered here without a network call.
const DUMMY_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';
const TEST_SECRETS: Record<string, boolean> = {
  '1x0000000000000000000000000000000AA': true,
  '2x0000000000000000000000000000000AA': false,
  '3x0000000000000000000000000000000AA': false,
};

export type TurnstileAction = 'account' | 'ranked';

interface SiteverifyResponse {
  success?: unknown;
  action?: unknown;
}

export async function verifyTurnstile(
  secret: string,
  token: unknown,
  remoteIp: string | null,
  action: TurnstileAction,
): Promise<boolean> {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) return false;
  const testOutcome = TEST_SECRETS[secret];
  if (testOutcome !== undefined) return testOutcome && token === DUMMY_TOKEN;
  try {
    const res = await fetch(SITEVERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ secret, response: token, ...(remoteIp ? { remoteip: remoteIp } : {}) }),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    const body = (await res.json()) as SiteverifyResponse;
    return body.success === true && body.action === action;
  } catch (error) {
    console.error('turnstile siteverify failed', error);
    return false;
  }
}
