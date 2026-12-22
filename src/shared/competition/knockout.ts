import { otherSeat, type PlayerResult, type Seat } from '../games/two-player';
import type { Placement } from './podium';

// The upper (0) or lower (1) line of a match in the bracket; who moves first is decided game by game.
export type Side = Seat;
export type Pair = readonly [string | null, string | null];

export interface KnockoutGame {
  // The room's round of that game, so recording it twice changes nothing.
  round: number;
  first: Side;
  winner: Side | null;
  reason: string;
  timesMs: readonly [number, number];
}

export type Decision = 'game' | 'time' | 'lot' | 'withdrawal' | 'no-show' | 'bye';

export interface KnockoutMatch {
  // A null player is still to be known or, once the match is decided by a bye, nobody.
  players: Pair;
  games: readonly KnockoutGame[];
  // Since when its next game can be played.
  readyAt: number | null;
  winner: Side | null;
  decision: Decision | null;
}

// Matches go round by round: with 8 lines, 0-3 are the first round, 4-5 the semifinals, 6 the final and 7 the one for third place.
export interface KnockoutState {
  entrants: readonly string[];
  // In the order they left.
  withdrawn: readonly string[];
  matches: readonly KnockoutMatch[];
}

export const MIN_ENTRANTS = 2;
export const MAX_GAMES_PER_MATCH = 2;
export const START_LIMIT_MS = 2 * 60_000;
export const RETURN_GRACE_MS = 30_000;

// `entrants` come already drawn by lot: the first ones get the byes.
export function createKnockout(entrants: readonly string[], at: number): KnockoutState | null {
  if (entrants.length < MIN_ENTRANTS || new Set(entrants).size !== entrants.length) return null;
  const size = bracketSize(entrants.length);
  const order = bracketOrder(size);
  const matches = Array.from({ length: size === 2 ? 1 : size }, (_, id): KnockoutMatch => {
    const players: Pair = id < size / 2 ? [entrants[order[2 * id]!] ?? null, entrants[order[2 * id + 1]!] ?? null] : [null, null];
    return { players, games: [], readyAt: null, winner: null, decision: null };
  });
  return settle({ entrants, withdrawn: [], matches }, at);
}

export function knockoutRounds({ entrants }: KnockoutState): number[][] {
  const rounds: number[][] = [];
  let start = 0;
  for (let count = bracketSize(entrants.length) / 2; count >= 1; count /= 2) {
    rounds.push(Array.from({ length: count }, (_, i) => start + i));
    start += count;
  }
  return rounds;
}

export function finalMatch({ entrants }: KnockoutState): number {
  return bracketSize(entrants.length) - 2;
}

export function thirdPlaceMatch({ entrants }: KnockoutState): number | null {
  const size = bracketSize(entrants.length);
  return size === 2 ? null : size - 1;
}

export function isReady(match: KnockoutMatch | undefined): match is KnockoutMatch & { players: readonly [string, string]; readyAt: number } {
  return match !== undefined && match.winner === null && match.readyAt !== null;
}

// Every match that can be played now, together or one by one.
export function readyMatches({ matches }: KnockoutState): number[] {
  return matches.flatMap((match, id) => (isReady(match) ? [id] : []));
}

export function readyMatchOf(state: KnockoutState, playerId: string): number | null {
  return readyMatches(state).find((id) => state.matches[id]?.players.includes(playerId)) ?? null;
}

export function stillPlaying({ matches }: KnockoutState, playerId: string): boolean {
  return matches.some((match) => match.winner === null && match.players.includes(playerId));
}

export function knockoutOver({ matches }: KnockoutState): boolean {
  return matches.every((match) => match.winner !== null);
}

// Who moves first: a rematch swaps the sides, and a new match favors whoever has opened fewer games.
export function openingSide(state: KnockoutState, matchId: number): Side {
  const match = state.matches[matchId];
  const last = match?.games.at(-1);
  if (last) return otherSeat(last.first);
  const opened = (side: Side): number =>
    state.matches.flatMap((m) => m.games.map((game) => m.players[game.first])).filter((id) => id === match?.players[side]).length;
  return opened(1) < opened(0) ? 1 : 0;
}

export function recordGame(
  state: KnockoutState,
  matchId: number,
  round: number,
  results: readonly [PlayerResult, PlayerResult],
  at: number,
): KnockoutState {
  const match = state.matches[matchId];
  if (!isReady(match) || match.games.some((game) => game.round === round)) return state;
  const first = match.players.indexOf(results[0].playerId);
  if ((first !== 0 && first !== 1) || match.players[otherSeat(first)] !== results[1].playerId) return state;
  const winning = results.findIndex((result) => result.result === 'win');
  const game: KnockoutGame = {
    round,
    first,
    winner: winning < 0 ? null : winning === 0 ? first : otherSeat(first),
    reason: results[0].reason,
    timesMs: first === 0 ? [results[0].timeMs, results[1].timeMs] : [results[1].timeMs, results[0].timeMs],
  };
  return settle(replaceMatch(state, matchId, { ...match, games: [...match.games, game], readyAt: at }), at);
}

// Leaves the competition: loses the match at hand and any later one, third place included.
export function withdraw(state: KnockoutState, playerId: string, at: number): KnockoutState {
  if (state.withdrawn.includes(playerId) || !stillPlaying(state, playerId)) return state;
  return settle({ ...state, withdrawn: [...state.withdrawn, playerId] }, at);
}

// A game nobody opened in time: whoever is away loses the match or, if both or neither are, whoever had to move first.
export function missStart(state: KnockoutState, matchId: number, online: readonly [boolean, boolean], at: number): KnockoutState {
  const match = state.matches[matchId];
  if (!isReady(match) || at < match.readyAt + START_LIMIT_MS) return state;
  const winner = online[0] === online[1] ? otherSeat(openingSide(state, matchId)) : online[0] ? 0 : 1;
  return settle(replaceMatch(state, matchId, { ...match, readyAt: null, winner, decision: 'no-show' }), at);
}

// Nobody can open a game without their rival, so one who comes back at the last minute still leaves time to do it.
export function rivalBack(state: KnockoutState, playerId: string, at: number): KnockoutState {
  const matchId = readyMatchOf(state, playerId);
  const match = matchId === null ? undefined : state.matches[matchId];
  if (matchId === null || !isReady(match) || match.players[openingSide(state, matchId)] === playerId) return state;
  const readyAt = at + RETURN_GRACE_MS - START_LIMIT_MS;
  return readyAt <= match.readyAt ? state : replaceMatch(state, matchId, { ...match, readyAt });
}

// The room was down: matches still to start get their whole time again.
export function renewStarts(state: KnockoutState, live: readonly number[], at: number): KnockoutState {
  const matches = state.matches.map((match, id) => (isReady(match) && !live.includes(id) ? { ...match, readyAt: at } : match));
  return matches.some((match, id) => match !== state.matches[id]) ? { ...state, matches } : state;
}

// Places already certain: whoever is still in the bracket has none until their matches end.
export function knockoutPlacements(state: KnockoutState): Placement[] {
  const placements: Placement[] = [];
  const place = (id: string | null, position: number): void => {
    if (id) placements.push({ id, place: position });
  };
  for (const round of knockoutRounds(state)) {
    // Whoever loses a semifinal still plays for third place.
    if (round.length !== 2) for (const id of round) place(loserOf(state.matches[id]), round.length + 1);
  }
  const third = thirdPlaceMatch(state);
  if (third !== null) {
    place(winnerOf(state.matches[third]), 3);
    place(loserOf(state.matches[third]), 4);
  }
  place(winnerOf(state.matches[finalMatch(state)]), 1);
  return placements.sort((a, b) => a.place - b.place);
}

export function matchesWon({ matches }: KnockoutState, id: string): number {
  return matches.filter((match) => match.decision !== 'bye' && winnerOf(match) === id).length;
}

export function winnerOf(match: KnockoutMatch | undefined): string | null {
  return match && match.winner !== null ? match.players[match.winner] : null;
}

export function loserOf(match: KnockoutMatch | undefined): string | null {
  return match && match.winner !== null ? match.players[otherSeat(match.winner)] : null;
}

function bracketSize(entrants: number): number {
  let size = 2;
  while (size < entrants) size *= 2;
  return size;
}

// Keeps the first ones drawn apart, so byes spread over the bracket and never meet each other.
function bracketOrder(size: number): number[] {
  let order = [0];
  while (order.length < size) {
    const last = order.length * 2 - 1;
    order = order.flatMap((line) => [line, last - line]);
  }
  return order;
}

function replaceMatch(state: KnockoutState, matchId: number, match: KnockoutMatch): KnockoutState {
  return { ...state, matches: state.matches.map((old, id) => (id === matchId ? match : old)) };
}

// Carries winners forward. A match only depends on earlier ones, so a single pass is enough.
function settle(state: KnockoutState, at: number): KnockoutState {
  const size = bracketSize(state.entrants.length);
  const matches: KnockoutMatch[] = [];
  state.matches.forEach((match, id) => {
    if (match.winner !== null) return void matches.push(match);
    const isThird = id === size - 1;
    const source = isThird ? size - 4 : 2 * (id - size / 2);
    const sources = id < size / 2 ? [] : [matches[source], matches[source + 1]];
    const players: Pair = sources.length === 0 ? match.players : [comesFrom(sources[0], isThird), comesFrom(sources[1], isThird)];
    const known = sources.every((from) => from?.winner !== null);
    const verdict = known ? decide(state, players, match.games) : null;
    const readyAt = known && !verdict ? (match.readyAt ?? at) : null;
    matches.push({ ...match, players, readyAt, winner: verdict?.winner ?? null, decision: verdict?.decision ?? null });
  });
  return { ...state, matches };
}

function comesFrom(match: KnockoutMatch | undefined, isThird: boolean): string | null {
  return isThird ? loserOf(match) : winnerOf(match);
}

function decide(
  { entrants, withdrawn }: KnockoutState,
  [upper, lower]: Pair,
  games: readonly KnockoutGame[],
): { winner: Side; decision: Decision } | null {
  if (upper === null || lower === null) return { winner: upper === null ? 1 : 0, decision: 'bye' };
  const last = games.at(-1);
  if (last && last.winner !== null) return { winner: last.winner, decision: 'game' };
  const left = [withdrawn.indexOf(upper), withdrawn.indexOf(lower)] as const;
  if (left[0] >= 0 || left[1] >= 0) {
    // If both left, the one who stayed longer goes on.
    const upperStays = left[0] < 0 || (left[1] >= 0 && left[0] > left[1]);
    return { winner: upperStays ? 0 : 1, decision: 'withdrawal' };
  }
  if (games.length < MAX_GAMES_PER_MATCH) return null;
  const spent = games.reduce((sum, game) => sum + game.timesMs[0] - game.timesMs[1], 0);
  if (spent !== 0) return { winner: spent < 0 ? 0 : 1, decision: 'time' };
  return { winner: entrants.indexOf(upper) < entrants.indexOf(lower) ? 0 : 1, decision: 'lot' };
}
