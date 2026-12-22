import { compareMarks, isBetter, markFrom, type Mark } from '../shared/boards';
import { rank } from '../shared/competition/podium';
import { KNIGHT_TOUR_ID } from '../shared/games/knight-tour';
import { newTrialBoard, type TrialGameId } from '../shared/games/trials';
import type { SizeMarks } from '../shared/protocol';
import { parseLog } from './move-log';

export interface FinishedRow {
  player_id: string;
  seed: string;
  started_at: number;
  status: string;
  log: string;
}

// The attempts already hold every mark of the group, so the best ones are read from them and never stored.
export function groupMarks(game: TrialGameId, attempts: readonly FinishedRow[]): SizeMarks[] {
  const sizes = new Map<number, Map<string, Mark>>();
  for (const attempt of attempts) {
    const size = newTrialBoard(game, attempt.seed)?.size;
    const mark = markOf(game, attempt);
    if (size === undefined || !mark) continue;
    const best = sizes.get(size) ?? new Map<string, Mark>();
    sizes.set(size, best);
    if (isBetter(mark, best.get(attempt.player_id))) best.set(attempt.player_id, mark);
  }
  return [...sizes]
    .sort(([a], [b]) => a - b)
    .map(([size, best]) => ({
      size,
      marks: rank([...best], ([, a], [, b]) => compareMarks(a, b)).map(({ item: [playerId, mark], place }) => ({ playerId, place, ...mark })),
    }));
}

// Everyone gets the whole table of the board at hand; of the other sizes, who leads and their own mark.
export function marksFor(all: readonly SizeMarks[], size: number, playerId: string): SizeMarks[] {
  return all.map((of) => (of.size === size ? of : { ...of, marks: of.marks.filter((mark) => mark.place === 1 || mark.playerId === playerId) }));
}

// Every accepted jump visits one more square, so the log alone tells how far a tour got.
function markOf(game: TrialGameId, { started_at, status, log }: FinishedRow): Mark | null {
  const moves = parseLog(log);
  const timeMs = (moves.at(-1)?.[1] ?? started_at) - started_at;
  return markFrom({ won: status === 'won', timeMs, ...(game === KNIGHT_TOUR_ID ? { score: moves.length + 1 } : {}) });
}
