import {
  MAX_GAMES_PER_MATCH,
  createKnockout,
  knockoutOver,
  openingSide,
  readyMatchOf,
  isReady,
  type KnockoutState,
} from '../shared/competition/knockout';
import { racePhase } from '../shared/competition/race';
import type { Team } from '../shared/competition/teams';
import { isDuelGame } from '../shared/games/duels';
import { otherSeat } from '../shared/games/two-player';
import type { AttemptStatus, GameId, PublicCompetition } from '../shared/protocol';
import { shuffled } from './random';

export type Competition =
  | { format: 'race'; entrants: string[]; closed: boolean; teams?: Team[] }
  | { format: 'knockout'; state: KnockoutState; teams?: Team[] };

export interface Watch {
  round: number;
  match: number;
}

// What the room keeps of a game, as far as a competition is concerned.
interface Played {
  round: number;
  gameId: GameId;
  competition?: Competition;
}

export interface Table {
  round: number;
  players: readonly [string | null, string | null];
}

// `teams` hold every one of the players, or are null when each plays for themselves.
// A knockout takes the rounds of all its games at once, so each one keeps its own row and the next round stays free.
export function openCompetition<G extends Played>(game: G, playerIds: readonly string[], at: number, teams: Team[] | null): G {
  const lined = teams ? { teams } : {};
  if (!isDuelGame(game.gameId)) return { ...game, competition: { format: 'race', entrants: [...playerIds], closed: false, ...lined } };
  const state = createKnockout(shuffled(playerIds), at);
  if (!state) return game;
  return { ...game, round: game.round + state.matches.length * MAX_GAMES_PER_MATCH, competition: { format: 'knockout', state, ...lined } };
}

export function knockoutOf({ competition }: Played): KnockoutState | null {
  return competition?.format === 'knockout' ? competition.state : null;
}

export function knockoutRunning(game: Played): boolean {
  const state = knockoutOf(game);
  return state !== null && !knockoutOver(state);
}

export function competitionOpen(game: Played): boolean {
  return game.competition?.format === 'race' ? !game.competition.closed : knockoutRunning(game);
}

// Teams are fixed once the race opens, so whoever arrives later would run for nobody.
export function mayRace({ competition }: Played, playerId: string): boolean {
  return competition?.format !== 'race' || !competition.teams || competition.entrants.includes(playerId);
}

export function entrantsOf({ competition }: Played): readonly string[] {
  if (!competition) return [];
  return competition.format === 'race' ? competition.entrants : competition.state.entrants;
}

export function duelRounds(game: Played): { from: number; to: number } {
  const state = knockoutOf(game);
  return state ? { from: firstRound(game, state), to: game.round - 1 } : { from: game.round, to: game.round };
}

export function matchAt(game: Played, round: number): number | null {
  const state = knockoutOf(game);
  if (!state || round >= game.round) return null;
  const offset = round - firstRound(game, state);
  return offset < 0 ? null : Math.floor(offset / MAX_GAMES_PER_MATCH);
}

// The game being played in a match, the one to come or, once decided, the last one that was played.
export function matchTable(game: Played, match: number): Table | null {
  const state = knockoutOf(game);
  const current = state?.matches[match];
  if (!state || !current) return null;
  const decided = current.winner !== null;
  if (decided ? current.games.length === 0 : !isReady(current)) return null;
  const index = decided ? current.games.length - 1 : current.games.length;
  const first = decided ? current.games[index]!.first : openingSide(state, match);
  return { round: firstRound(game, state) + match * MAX_GAMES_PER_MATCH + index, players: [current.players[first], current.players[otherSeat(first)]] };
}

// Players always see their own match while it waits for them; anyone else, the one they chose.
export function viewedMatch(game: Played, playerId: string, watch: Watch | undefined): number | null {
  const state = knockoutOf(game);
  if (!state) return null;
  return readyMatchOf(state, playerId) ?? (watch?.round === game.round ? watch.match : null);
}

// Once closed it stays so: whoever arrives later does not reopen it.
export function raceFinished(game: Played, attempts: readonly { playerId: string; status: AttemptStatus }[], awaited: (playerId: string) => boolean): boolean {
  if (game.competition?.format !== 'race' || game.competition.closed) return false;
  const expected = game.competition.entrants.filter(awaited);
  return racePhase(attempts, expected) === 'over';
}

export function publicCompetition(game: Played, liveRounds: readonly number[]): PublicCompetition | null {
  const { competition } = game;
  if (!competition) return null;
  if (competition.format === 'race') return competition;
  return { ...competition, live: liveRounds.map((round) => matchAt(game, round)).filter((id) => id !== null), match: null };
}

function firstRound(game: Played, state: KnockoutState): number {
  return game.round - state.matches.length * MAX_GAMES_PER_MATCH;
}
