import { KNIGHT_MAX_SIZE, KNIGHT_MIN_SIZE, KNIGHT_TOUR_ID, canStartTour, formatKnightSeed } from '../../shared/games/knight-tour';
import { formatSquareSeed, type Grid } from '../../shared/games/magic-square';
import type { TrialGameId } from '../../shared/games/trials';
import { randomInt } from '../random';

const LO_SHU: readonly number[] = [2, 7, 6, 9, 5, 1, 4, 3, 8];
const FOUR_BY_FOUR: readonly (readonly number[])[] = [
  [16, 3, 2, 13, 5, 10, 11, 8, 9, 6, 7, 12, 4, 15, 14, 1],
  [7, 12, 1, 14, 2, 13, 8, 11, 16, 3, 10, 5, 9, 6, 15, 4],
  [1, 15, 14, 4, 12, 6, 7, 9, 8, 10, 11, 5, 13, 3, 2, 16],
];
export const SQUARE_SEED_SIZES: readonly number[] = [3, 4];
const FIXED_CELLS: Record<number, number> = { 3: 1, 4: 4 };

export function randomTrialSeed(game: TrialGameId, size?: number): string {
  return game === KNIGHT_TOUR_ID ? randomKnightSeed(size) : randomSquareSeed(size);
}

export function randomKnightSeed(size = KNIGHT_MIN_SIZE + randomInt(KNIGHT_MAX_SIZE - KNIGHT_MIN_SIZE + 1)): string {
  const starts = Array.from({ length: size * size }, (_, i) => i).filter((i) => canStartTour(size, i));
  return formatKnightSeed({ size, start: starts[randomInt(starts.length)] as number });
}

// The fixed cells come from a known solution, so every seed can be solved; a 3×3 never fixes its centre, always 5.
export function randomSquareSeed(size = 3): string {
  const solutions = magicSquares(size);
  const solution = solutions[randomInt(solutions.length)] as number[];
  const cells = Array.from({ length: size * size }, (_, i) => i).filter((i) => !(size === 3 && i === 4));
  const fixed: Grid = Array<number | null>(size * size).fill(null);
  for (let left = FIXED_CELLS[size] ?? 1; left > 0; left--) {
    const cell = cells.splice(randomInt(cells.length), 1)[0] as number;
    fixed[cell] = solution[cell] as number;
  }
  return formatSquareSeed({ size, fixed });
}

export function magicSquares(size: number): number[][] {
  if (size === 3) return symmetries(LO_SHU, 3);
  if (size === 4) {
    const last = size * size + 1;
    const all = FOUR_BY_FOUR.flatMap((square) => [...symmetries(square, 4), ...symmetries(square.map((v) => last - v), 4)]);
    return [...new Map(all.map((s) => [s.join(','), s])).values()];
  }
  throw new Error(`no magic squares of size ${size}`);
}

export function loShuSymmetries(): number[][] {
  return symmetries(LO_SHU, 3);
}

function symmetries(square: readonly number[], n: number): number[][] {
  const rotate = (g: readonly number[]) => g.map((_, i) => g[(n - 1 - (i % n)) * n + Math.floor(i / n)] as number);
  const mirror = (g: readonly number[]) => g.map((_, i) => g[Math.floor(i / n) * n + (n - 1 - (i % n))] as number);
  const out: number[][] = [];
  let grid = square.slice();
  for (let r = 0; r < 4; r++) {
    out.push(grid, mirror(grid));
    grid = rotate(grid);
  }
  return out;
}
