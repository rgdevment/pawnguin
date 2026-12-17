export const MAGIC_SQUARE_ID = 'magic-square';
export const SQUARE_MIN_SIZE = 3;
export const SQUARE_MAX_SIZE = 8;

const SEED_PATTERN = /^([3-8])(?::(.+))?$/;
const FIXED_PATTERN = /^(\d{1,2})=(\d{1,2})$/;

export type Grid = (number | null)[];

export interface SquareSetup {
  size: number;
  fixed: Grid;
}

export interface SquareMove {
  cell: number;
  value: number | null;
}

export interface Line {
  cells: number[];
  sum: number;
  full: boolean;
}

export const magicSum = (size: number): number => (size * (size * size + 1)) / 2;

export function parseSquareSeed(seed: string): SquareSetup | null {
  const match = SEED_PATTERN.exec(seed);
  if (!match?.[1]) return null;
  const size = Number(match[1]);
  const cells = size * size;
  const fixed: Grid = Array<number | null>(cells).fill(null);
  if (match[2] !== undefined) {
    const used = new Set<number>();
    for (const part of match[2].split(',')) {
      const pair = FIXED_PATTERN.exec(part);
      if (!pair) return null;
      const cell = Number(pair[1]);
      const value = Number(pair[2]);
      if (cell >= cells || value < 1 || value > cells || fixed[cell] !== null || used.has(value)) return null;
      fixed[cell] = value;
      used.add(value);
    }
  }
  return { size, fixed };
}

export function formatSquareSeed({ size, fixed }: SquareSetup): string {
  const parts = fixed.flatMap((value, cell) => (value === null ? [] : [`${cell}=${value}`]));
  return parts.length === 0 ? String(size) : `${size}:${parts.join(',')}`;
}

export function parseSquareMove(raw: unknown, size: number): SquareMove | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { cell, value } = raw as { cell?: unknown; value?: unknown };
  const cells = size * size;
  if (typeof cell !== 'number' || !Number.isInteger(cell) || cell < 0 || cell >= cells) return null;
  if (value === null) return { cell, value: null };
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > cells) return null;
  return { cell, value };
}

// Rows, then columns, then the diagonal from the top left and the one from the top right.
export function lines(grid: Grid, size: number): Line[] {
  const groups: number[][] = [];
  for (let i = 0; i < size; i++) groups.push(Array.from({ length: size }, (_, j) => i * size + j));
  for (let i = 0; i < size; i++) groups.push(Array.from({ length: size }, (_, j) => j * size + i));
  groups.push(Array.from({ length: size }, (_, i) => i * size + i));
  groups.push(Array.from({ length: size }, (_, i) => i * size + (size - 1 - i)));
  return groups.map((cells) => ({
    cells,
    sum: cells.reduce((total, c) => total + (grid[c] ?? 0), 0),
    full: cells.every((c) => grid[c] !== null && grid[c] !== undefined),
  }));
}

export function isMagic(grid: Grid, size: number): boolean {
  const cells = size * size;
  if (grid.length !== cells) return false;
  const seen = new Set<number>();
  for (const value of grid) {
    if (value === null || value < 1 || value > cells || seen.has(value)) return false;
    seen.add(value);
  }
  const target = magicSum(size);
  return lines(grid, size).every((line) => line.sum === target);
}
