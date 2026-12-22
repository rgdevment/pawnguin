import { normalizeHandle, randomNonce, sign, verify } from '../accounts/tokens';
import { isRankedGame, type RankedGame } from '../../shared/boards';

const PURPOSE = 'ranked-v1';
export const TICKET_START_WINDOW_MS = 2 * 60 * 1000;
const CLOCK_SKEW_MS = 5000;

export interface Ticket {
  handle: string;
  game: RankedGame;
  issuedAt: number;
  nonce: string;
  automated: boolean;
}

export function issueTicket(secret: string, handle: string, game: RankedGame, automated: boolean, now = Date.now()): Promise<string> {
  return sign(secret, PURPOSE, [handle, game, String(now), randomNonce(), automated ? '1' : '0']);
}

export async function readTicket(secret: string, token: unknown): Promise<Ticket | null> {
  const fields = await verify(secret, PURPOSE, token, 5);
  if (!fields) return null;
  const [rawHandle, game, issuedAt, nonce, automated] = fields as [string, string, string, string, string];
  const handle = normalizeHandle(rawHandle);
  const at = Number(issuedAt);
  if (!handle || !isRankedGame(game) || !Number.isSafeInteger(at)) return null;
  return { handle, game, issuedAt: at, nonce, automated: automated === '1' };
}

export function startedInWindow(ticket: Ticket, startedAt: number): boolean {
  return startedAt >= ticket.issuedAt - CLOCK_SKEW_MS && startedAt <= ticket.issuedAt + TICKET_START_WINDOW_MS;
}
