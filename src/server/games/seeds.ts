import { KNIGHT_MAX_SIZE, KNIGHT_MIN_SIZE, KNIGHT_TOUR_ID, canStartTour, formatKnightSeed } from '../../shared/games/knight-tour';
import { formatSquareSeed, type Grid } from '../../shared/games/magic-square';
import type { TrialGameId } from '../../shared/games/trials';
import { randomInt } from '../random';

const LO_SHU: readonly number[] = [2, 7, 6, 9, 5, 1, 4, 3, 8];
const SQUARE_SIZE = 3;
const SQUARE_CENTER = 4;

export function randomTrialSeed(game: TrialGameId): string {
  return game === KNIGHT_TOUR_ID ? randomKnightSeed() : randomSquareSeed();
}

export function randomKnightSeed(): string {
  const size = KNIGHT_MIN_SIZE + randomInt(KNIGHT_MAX_SIZE - KNIGHT_MIN_SIZE + 1);
  const starts = Array.from({ length: size * size }, (_, i) => i).filter((i) => canStartTour(size, i));
  return formatKnightSeed({ size, start: starts[randomInt(starts.length)] as number });
}

// Every 3×3 magic square is a symmetry of Lo Shu with 5 in the centre, so one fixed side cell picks the variant.
export function randomSquareSeed(): string {
  const solution = loShuSymmetries()[randomInt(8)] as number[];
  const cells = Array.from({ length: SQUARE_SIZE * SQUARE_SIZE }, (_, i) => i).filter((i) => i !== SQUARE_CENTER);
  const cell = cells[randomInt(cells.length)] as number;
  const fixed: Grid = Array<number | null>(SQUARE_SIZE * SQUARE_SIZE).fill(null);
  fixed[cell] = solution[cell] as number;
  return formatSquareSeed({ size: SQUARE_SIZE, fixed });
}

export function loShuSymmetries(): number[][] {
  const n = SQUARE_SIZE;
  const rotate = (g: readonly number[]) => g.map((_, i) => g[(n - 1 - (i % n)) * n + Math.floor(i / n)] as number);
  const mirror = (g: readonly number[]) => g.map((_, i) => g[Math.floor(i / n) * n + (n - 1 - (i % n))] as number);
  const out: number[][] = [];
  let grid = LO_SHU.slice();
  for (let r = 0; r < 4; r++) {
    out.push(grid, mirror(grid));
    grid = rotate(grid);
  }
  return out;
}
