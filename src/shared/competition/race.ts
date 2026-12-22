import { KNIGHT_TOUR_ID } from '../games/knight-tour';
import { lines, magicSum } from '../games/magic-square';
import type { TrialBoard, TrialGameId } from '../games/trials';
import type { PublicAttempt } from '../protocol';
import { rank, type Placement } from './podium';

export interface Reach {
  reach: number;
  goal: number;
}

export type RaceRun = Pick<PublicAttempt, 'playerId' | 'status' | 'timeMs' | 'voided'> & Reach;

export interface RaceStanding {
  run: RaceRun;
  // No place for an attempt the anticheat rejected.
  place: number | null;
}

export type RacePhase = 'waiting' | 'running' | 'over';

// How far an attempt got: squares visited, or lines the player made add up. Filled cells would reward any numbers.
export function trialReach(board: TrialBoard): Reach {
  if (board.game === KNIGHT_TOUR_ID) return { reach: board.path.length, goal: board.size * board.size };
  const target = magicSum(board.size);
  const values = board.cells.filter((value) => value !== null);
  const repeated = new Set(values.filter((value, i) => values.indexOf(value) !== i));
  const open = lines(board.cells, board.size).filter((line) => line.cells.some((cell) => !board.fixed.includes(cell)));
  const made = open.filter((line) => line.full && line.sum === target && !line.cells.some((cell) => repeated.has(board.cells[cell] as number)));
  return { reach: made.length, goal: open.length };
}

// Whoever finished goes first, by time; then whoever got further and, in the knight's tour, sooner.
export function compareRuns(game: TrialGameId, a: RaceRun, b: RaceRun): number {
  const won = Number(b.status === 'won') - Number(a.status === 'won');
  if (won !== 0) return won;
  if (a.status !== 'won') {
    if (a.reach !== b.reach) return b.reach - a.reach;
    // Only there does every move advance: in a square, the last move's time would reward giving up.
    if (game !== KNIGHT_TOUR_ID) return 0;
  }
  // A running attempt has no time yet.
  const [timeA, timeB] = [a.timeMs ?? Infinity, b.timeMs ?? Infinity];
  return timeA === timeB ? 0 : timeA - timeB;
}

export function raceStandings(game: TrialGameId, runs: readonly RaceRun[]): RaceStanding[] {
  const valid = rank(
    runs.filter((run) => !run.voided),
    (a, b) => compareRuns(game, a, b),
  ).map(({ item, place }) => ({ run: item, place }));
  return [...valid, ...runs.filter((run) => run.voided).map((run) => ({ run, place: null }))];
}

export function racePlacements(standings: readonly RaceStanding[]): Placement[] {
  return standings.flatMap(({ run, place }) => (place === null ? [] : [{ id: run.playerId, place }]));
}

// `expected` are the players still wanted at the start; the race waits for them as long as they are listed.
export function racePhase(runs: readonly Pick<RaceRun, 'playerId' | 'status'>[], expected: readonly string[]): RacePhase {
  if (runs.length === 0) return 'waiting';
  const started = new Set(runs.map((run) => run.playerId));
  const pending = runs.some((run) => run.status === 'playing') || expected.some((id) => !started.has(id));
  return pending ? 'running' : 'over';
}
