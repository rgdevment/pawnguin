import type { PlayerResult } from '../games/two-player';

// `id` is whoever competes: a player today, a team later. Equal places are ties.
export interface Placement {
  id: string;
  place: number;
}

export interface PodiumStep {
  place: 1 | 2 | 3;
  ids: string[];
}

export interface Podium {
  steps: PodiumStep[];
  rest: Placement[];
}

// Ties share a place and use up the ones after it: 1, 1, 3.
export function rank<T>(items: readonly T[], compare: (a: T, b: T) => number): { item: T; place: number }[] {
  const ranked: { item: T; place: number }[] = [];
  for (const item of [...items].sort(compare)) {
    const previous = ranked.at(-1);
    const tied = previous !== undefined && compare(previous.item, item) === 0;
    ranked.push({ item, place: tied ? previous.place : ranked.length + 1 });
  }
  return ranked;
}

export function podium(placements: readonly Placement[]): Podium {
  const steps = ([1, 2, 3] as const)
    .map((place) => ({ place, ids: placements.filter((p) => p.place === place).map((p) => p.id) }))
    .filter((step) => step.ids.length > 0);
  return { steps, rest: placements.filter((p) => p.place > 3).sort((a, b) => a.place - b.place) };
}

// A single game for two is a competition too; a draw leaves both in first place.
export function duelPlacements(results: readonly [PlayerResult, PlayerResult]): Placement[] {
  return rank(results, (a, b) => Number(a.result === 'loss') - Number(b.result === 'loss')).map(({ item, place }) => ({ id: item.playerId, place }));
}
