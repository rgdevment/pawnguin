import { knockoutOver, knockoutPlacements, matchesWon } from '../../shared/competition/knockout';
import { podium, type Placement } from '../../shared/competition/podium';
import { racePlacements, raceStandings } from '../../shared/competition/race';
import { teamStandings, type Team } from '../../shared/competition/teams';
import type { PublicState } from '../../shared/protocol';
import { countText, playersLookup } from './competitors';
import type { PodiumModel } from './podium';
import { RACE_NOTES, runScore } from './race';
import type { TeamResultModel } from './team-result';
import { nameOf } from './types';

export function competitionOver({ competition }: PublicState): boolean {
  if (!competition) return false;
  return competition.format === 'race' ? competition.closed : knockoutOver(competition.state);
}

// The ones being played with or, between competitions, the ones being made up.
export function currentTeams(state: PublicState): Team[] | null {
  return state.competition && !competitionOver(state) ? (state.competition.teams ?? null) : state.teams;
}

interface Results {
  placements: Placement[];
  unplaced: string[];
  competitors: number;
  score(id: string): string;
  note: string;
}

function resultsOf({ competition, trial }: PublicState): Results | null {
  if (competition?.format === 'race' && trial) {
    const { game, attempts } = trial;
    const standings = raceStandings(game, attempts);
    const runs = new Map(standings.map(({ run }) => [run.playerId, run]));
    return {
      placements: racePlacements(standings),
      unplaced: standings.filter((s) => s.place === null).map((s) => s.run.playerId),
      competitors: attempts.length,
      score: (id) => {
        const run = runs.get(id);
        return run ? runScore(game, run) : 'no empezó';
      },
      note: RACE_NOTES[game],
    };
  }
  if (competition?.format !== 'knockout') return null;
  const { state } = competition;
  return {
    placements: knockoutPlacements(state),
    unplaced: [],
    competitors: state.entrants.length,
    score: (id) => countText(matchesWon(state, id), 'partida ganada', 'partidas ganadas'),
    note: '',
  };
}

function shared(state: PublicState, me: string) {
  return { lookup: playersLookup(state, me), canRepeat: state.host === me, hostName: nameOf(state, state.host) };
}

export function podiumModel(state: PublicState, me: string, gameName: string): PodiumModel | null {
  const results = resultsOf(state);
  if (!results) return null;
  const { placements, unplaced, competitors, score, note } = results;
  return {
    ...shared(state, me),
    context: `Sala ${state.code} · ${gameName} · ${countText(competitors, 'jugador', 'jugadores')}`,
    podium: podium(placements),
    unplaced,
    score,
    note,
  };
}

export function teamResultModel(state: PublicState, me: string, gameName: string): TeamResultModel | null {
  const results = resultsOf(state);
  const teams = state.competition?.teams;
  if (!results || !teams) return null;
  return {
    ...shared(state, me),
    context: `Sala ${state.code} · ${gameName}`,
    standings: teamStandings(teams, results.placements),
    me,
    detail: results.score,
  };
}
