import { knightTargets } from '../src/shared/games/knight-tour';
import type { Grid } from '../src/shared/games/magic-square';
import { loShuSymmetries } from '../src/server/games/seeds';

/** Warnsdorff-ordered backtracking: a full tour from `start` as square indexes, or null. */
export function knightTour(size: number, start: number): number[] | null {
  const visited = new Set([start]);
  const path = [start];
  const dfs = (): boolean => {
    if (path.length === size * size) return true;
    const ranked = knightTargets(path.at(-1) as number, size, visited)
      .map((to) => ({ to, degree: knightTargets(to, size, visited).length }))
      .sort((x, y) => x.degree - y.degree || x.to - y.to);
    for (const { to } of ranked) {
      visited.add(to);
      path.push(to);
      if (dfs()) return true;
      path.pop();
      visited.delete(to);
    }
    return false;
  };
  return dfs() ? path : null;
}

/** The shortest dead-end walk found among random ones, start included. */
export function stuckPath(size: number, start: number, walks = 400): number[] {
  let best: number[] | null = null;
  for (let w = 0; w < walks; w++) {
    const path = [start];
    const visited = new Set(path);
    for (;;) {
      const targets = knightTargets(path.at(-1) as number, size, visited);
      if (targets.length === 0) break;
      const dead = targets.filter((t) => knightTargets(t, size, new Set([...visited, t])).length === 0);
      const to = (dead.length > 0 && path.length + 1 < size * size ? dead : targets)[Math.floor(Math.random() * (dead.length > 0 ? dead.length : targets.length))] as number;
      path.push(to);
      visited.add(to);
    }
    if (path.length < size * size && (!best || path.length < best.length)) best = path;
  }
  if (!best) throw new Error('no dead end found');
  return best;
}

/** A magic 3×3 square consistent with the one fixed cell. */
export function squareSolution(cells: Grid, fixed: number[]): number[] {
  const cell = fixed[0] as number;
  const found = loShuSymmetries().find((s) => s[cell] === cells[cell]);
  if (!found) throw new Error('fixed cell matches no Lo Shu symmetry');
  return found;
}
