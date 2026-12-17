import type { TrialGameId } from '../shared/games/trials';

// Accounts, Turnstile and the ranking plug in here; until then every solo attempt is practice.
export interface RankedSupport {
  accountName(): string | null;
  ticket(game: TrialGameId, size: number): Promise<string | null>;
}

export const ranked: RankedSupport = {
  accountName: () => null,
  ticket: async () => null,
};
