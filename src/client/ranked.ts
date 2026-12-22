import { sizedBoard } from '../shared/boards';
import type { TrialGameId } from '../shared/games/trials';
import { cachedHandle, currentHandle } from './account';
import { requestRankedTicket, type TicketOutcome } from './ranked-attempt';

export const ranked = {
  accountName: cachedHandle,
  loadAccount: currentHandle,
  async ticket(game: TrialGameId, size: number): Promise<TicketOutcome> {
    const board = sizedBoard(game, size);
    return board ? requestRankedTicket(board) : { error: 'failed' };
  },
};
