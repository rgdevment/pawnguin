export const KNIGHT_TOUR_ID = 'knight-tour';
export const KNIGHT_MIN_SIZE = 5;
export const KNIGHT_MAX_SIZE = 8;
export const KNIGHT_DEFAULT_SIZE = 8;

const FILES = 'abcdefgh';
const SEED_PATTERN = /^(?:([5-8]):)?([a-h][1-8])$/;
const SQUARE_PATTERN = /^([a-h])([1-8])$/;
const JUMPS: readonly (readonly [number, number])[] = [
  [1, 2],
  [2, 1],
  [-1, 2],
  [-2, 1],
  [1, -2],
  [2, -1],
  [-1, -2],
  [-2, -1],
];

export interface KnightSetup {
  size: number;
  start: number;
}

export interface KnightMove {
  to: string;
}

export function squareName(index: number, size: number): string {
  return `${FILES[index % size]}${Math.floor(index / size) + 1}`;
}

export function parseSquare(text: string, size: number): number | null {
  const match = SQUARE_PATTERN.exec(text.toLowerCase());
  if (!match?.[1] || !match[2]) return null;
  const file = FILES.indexOf(match[1]);
  const rank = Number(match[2]) - 1;
  return file < size && rank < size ? rank * size + file : null;
}

export function parseKnightSeed(seed: string): KnightSetup | null {
  const match = SEED_PATTERN.exec(seed.toLowerCase());
  if (!match?.[2]) return null;
  const size = match[1] === undefined ? KNIGHT_DEFAULT_SIZE : Number(match[1]);
  const start = parseSquare(match[2], size);
  return start === null ? null : { size, start };
}

export function formatKnightSeed({ size, start }: KnightSetup): string {
  const square = squareName(start, size);
  return size === KNIGHT_DEFAULT_SIZE ? square : `${size}:${square}`;
}

export function parseKnightMove(raw: unknown, size: number): KnightMove | null {
  const to = typeof raw === 'string' ? raw : typeof raw === 'object' && raw !== null ? (raw as { to?: unknown }).to : undefined;
  if (typeof to !== 'string') return null;
  const index = parseSquare(to, size);
  return index === null ? null : { to: squareName(index, size) };
}

export function isKnightJump(from: number, to: number, size: number): boolean {
  const df = Math.abs((from % size) - (to % size));
  const dr = Math.abs(Math.floor(from / size) - Math.floor(to / size));
  return (df === 1 && dr === 2) || (df === 2 && dr === 1);
}

export function knightTargets(from: number, size: number, visited: ReadonlySet<number>): number[] {
  const file = from % size;
  const rank = Math.floor(from / size);
  const targets: number[] = [];
  for (const [df, dr] of JUMPS) {
    const f = file + df;
    const r = rank + dr;
    if (f < 0 || f >= size || r < 0 || r >= size) continue;
    const index = r * size + f;
    if (!visited.has(index)) targets.push(index);
  }
  return targets;
}

// On an odd board a full tour must start on the colour with one square more: a1's, where file + rank is even.
export function canStartTour(size: number, start: number): boolean {
  return size % 2 === 0 || ((start % size) + Math.floor(start / size)) % 2 === 0;
}
