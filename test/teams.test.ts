import { describe, expect, it } from 'vitest';
import type { Lookup } from '../src/client/views/competitors';
import { averageText, scoringNote, winnerText } from '../src/client/views/team-result';
import { canOpen, openingHint, teamStatus, teamsLookup, withoutTeam, type TeamsModel } from '../src/client/views/teams';
import { createKnockout, knockoutOver, knockoutPlacements, readyMatches, recordGame } from '../src/shared/competition/knockout';
import { podium, type Placement } from '../src/shared/competition/podium';
import { racePlacements, raceStandings, type RaceRun } from '../src/shared/competition/race';
import {
  TEAM_IDS,
  dealTeams,
  joinTeam,
  lineUp,
  pointsFor,
  resizeTeams,
  teamOf,
  teamPlacements,
  teamStandings,
  type Team,
  type TeamId,
  type TeamStanding,
} from '../src/shared/competition/teams';
import { KNIGHT_TOUR_ID } from '../src/shared/games/knight-tour';
import { playerResults } from '../src/shared/games/two-player';

const [RED, BLUE, ORANGE, GREEN] = TEAM_IDS;
const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `p${i}`);

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const team = (id: TeamId, ...members: string[]): Team => ({ id, members });
const teams = (...list: Team[]): readonly Team[] => freeze(list);
// `p3` placed 3rd, and so on.
const at = (...places: number[]): Placement[] => freeze(places.map((place) => ({ id: `p${place}`, place })));
const placed = (entries: Record<string, number>): Placement[] => freeze(Object.entries(entries).map(([id, place]) => ({ id, place })));
const table = (standings: readonly TeamStanding[]) => standings.map((t) => [t.id, t.place, t.points]);
const scores = (standings: readonly TeamStanding[]) =>
  Object.fromEntries(standings.flatMap((t) => t.members.map((m) => [m.id, [m.place, m.points]])));
const sizes = (list: readonly Team[]) => list.map((t) => t.members.length);

describe('teamStandings', () => {
  const pairs = teams(team(RED, 'p1', 'p4'), team(BLUE, 'p2', 'p3', 'p5'));

  it('gives N to the first, one less per place and 0 without one', () => {
    expect([1, 2, 5, null].map((place) => pointsFor(place, 5))).toEqual([5, 4, 1, 0]);
  });

  it('orders by average, not by total', () => {
    const result = teamStandings(pairs, at(1, 2, 3, 4, 5));
    expect(table(result)).toEqual([
      [RED, 1, 7],
      [BLUE, 2, 8],
    ]);
    expect(result[0]!.average).toBeCloseTo(3.5);
    expect(result[1]!.average).toBeCloseTo(8 / 3);
  });

  it('shares a place and its points between tied players', () => {
    const result = teamStandings(teams(team(RED, 'a'), team(BLUE, 'b'), team(ORANGE, 'c')), placed({ a: 1, b: 1, c: 3 }));
    expect(scores(result)).toEqual({ a: [1, 3], b: [1, 3], c: [3, 1] });
  });

  it('counts a member without a place as 0 in the average', () => {
    const result = teamStandings(teams(team(RED, 'p1', 'x'), team(BLUE, 'p2')), at(1, 2));
    expect(table(result)).toEqual([
      [BLUE, 1, 2],
      [RED, 2, 3],
    ]);
    expect(scores(result).x).toEqual([null, 0]);
  });

  it('ignores the places of players without a team', () => {
    const result = teamStandings(teams(team(RED, 'p2'), team(BLUE, 'p4')), at(1, 2, 3, 4));
    expect(scores(result)).toEqual({ p2: [1, 2], p4: [2, 1] });
  });

  it('moves the others up when an attempt is voided, keeping N', () => {
    const result = teamStandings(teams(team(RED, 'p1', 'p3'), team(BLUE, 'p2', 'p4')), at(1, 3, 4));
    expect(scores(result)).toEqual({ p1: [1, 4], p2: [null, 0], p3: [2, 3], p4: [3, 2] });
  });

  // Sums 16, 32 and 7 of 55: two averages of exactly 16/3 from 3 and 6 members.
  it('breaks an equal average in thirds by the best placed member', () => {
    const three = team(RED, 'p1', 'p6', 'p10');
    const six = team(BLUE, 'p2', 'p3', 'p5', 'p7', 'p8', 'p9');
    const result = teamStandings(teams(six, three, team(ORANGE, 'p4')), at(1, 2, 3, 4, 5, 6, 7, 8, 9, 10));
    expect(table(result)).toEqual([
      [ORANGE, 1, 7],
      [RED, 2, 16],
      [BLUE, 3, 32],
    ]);
  });

  // 39/7 beats 16/3 although the smaller team has the winner.
  it('compares a sevenths average with a thirds one', () => {
    const three = team(RED, 'p1', 'p6', 'p10');
    const seven = team(BLUE, 'p2', 'p3', 'p4', 'p5', 'p7', 'p8', 'p9');
    expect(table(teamStandings(teams(three, seven), at(1, 2, 3, 4, 5, 6, 7, 8, 9, 10)))).toEqual([
      [BLUE, 1, 39],
      [RED, 2, 16],
    ]);
  });

  it('gives no place to a team where nobody has one', () => {
    const pair = teams(team(RED, 'p1'), team(BLUE, 'p2'));
    const result = teamStandings(pair, at(2));
    expect(table(result)).toEqual([
      [BLUE, 1, 2],
      [RED, null, 0],
    ]);
    expect(teamPlacements(result)).toEqual([{ id: BLUE, place: 1 }]);
    expect(teamPlacements(teamStandings(pair, []))).toEqual([]);
  });

  it('shares the place when average and best member are equal, skipping the next one', () => {
    const list = teams(team(RED, 'a', 'c'), team(BLUE, 'b', 'd'), team(ORANGE, 'e'));
    const result = teamStandings(list, placed({ a: 1, b: 1, c: 3, d: 3, e: 5 }));
    expect(result.map((t) => [t.place, t.points])).toEqual([
      [1, 8],
      [1, 8],
      [3, 1],
    ]);
    expect(result[2]!.id).toBe(ORANGE);
  });
});

describe('resizeTeams', () => {
  const three = teams(team(RED, 'a'), team(BLUE, 'b'), team(ORANGE, 'c'));

  it.each([
    [-1, 2],
    [1, 2],
    [2, 2],
    [6, 6],
    [9, 6],
  ])('clamps %i to %i teams', (asked, got) => {
    expect(resizeTeams(three, asked).map((t) => t.id)).toEqual(TEAM_IDS.slice(0, got));
  });

  it('keeps the first teams and drops the members of removed ones', () => {
    expect(resizeTeams(three, 2)).toEqual([team(RED, 'a'), team(BLUE, 'b')]);
    expect(resizeTeams(three, 4)).toEqual([...three, team(GREEN)]);
  });
});

describe('joinTeam', () => {
  const two = teams(team(RED, 'a', 'b'), team(BLUE, 'c'));

  it('moves a player so they are never in two teams', () => {
    expect(joinTeam(two, 'a', BLUE)).toEqual([team(RED, 'b'), team(BLUE, 'c', 'a')]);
    expect(joinTeam(two, 'd', RED)).toEqual([team(RED, 'a', 'b', 'd'), team(BLUE, 'c')]);
    expect(sizes(joinTeam(two, 'a', RED))).toEqual([2, 1]);
  });

  it('leaves the team on null', () => {
    expect(joinTeam(two, 'c', null)).toEqual([team(RED, 'a', 'b'), team(BLUE)]);
    expect(teamOf(two, 'c')).toBe(BLUE);
    expect(teamOf(two, 'z')).toBeNull();
  });
});

describe('dealTeams', () => {
  it('deals everyone once into teams that differ by one at most', () => {
    for (let n = 2; n <= 64; n++) {
      for (let count = 2; count <= 6; count++) {
        const dealt = dealTeams(freeze(names(n)), count);
        expect(dealt).toHaveLength(count);
        expect(dealt.flatMap((t) => t.members).sort()).toEqual(names(n).sort());
        expect(Math.max(...sizes(dealt)) - Math.min(...sizes(dealt)), `${n} in ${count}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('lineUp', () => {
  it('drops absent members before looking for the smallest team', () => {
    const lined = lineUp(teams(team(RED, 'a', 'x', 'y'), team(BLUE, 'b', 'c')), freeze(['a', 'b', 'c', 'n']))!;
    expect(lined.map((t) => [t.id, [...t.members].sort()])).toEqual([
      [RED, ['a', 'n']],
      [BLUE, ['b', 'c']],
    ]);
  });

  it('opens no empty team when two already have someone', () => {
    const lined = lineUp(teams(team(RED, 'a'), team(BLUE, 'b'), team(ORANGE, 'gone')), ['a', 'b', 'c', 'd'])!;
    expect(lined.map((t) => t.id)).toEqual([RED, BLUE]);
    expect(sizes(lined)).toEqual([2, 2]);
  });

  it('fills an empty team when only one was chosen, and drops those left empty', () => {
    const empty = teams(team(RED, 'a'), team(BLUE), team(ORANGE));
    expect(sizes(lineUp(empty, ['a', 'b'])!)).toEqual([1, 1]);
    expect(sizes(lineUp(resizeTeams([], 6), ['a', 'b', 'c'])!)).toEqual([1, 1, 1]);
  });

  it.each([
    ['one player', resizeTeams([], 2), ['a']],
    ['everyone in one team', [team(RED, 'a', 'b'), team(BLUE)], ['a', 'b']],
    ['nobody', [team(RED, 'a'), team(BLUE, 'b')], []],
  ])('is null with %s', (_, list, present) => {
    expect(lineUp(freeze(list), present)).toBeNull();
  });
});

describe('standings of a whole competition', () => {
  function expectValidStandings(list: readonly Team[], placements: readonly Placement[], unplaced: number): void {
    const n = list.flatMap((t) => t.members).length;
    const result = teamStandings(list, placements);
    const members = result.flatMap((t) => t.members);
    expect(members.filter((m) => m.place === null && m.points === 0)).toHaveLength(unplaced);
    for (const member of members.filter((m) => m.place !== null)) {
      expect(Number.isInteger(member.points) && member.points >= 1 && member.points <= n, `${member.points} of ${n}`).toBe(true);
    }
    const { steps, rest } = podium(teamPlacements(result));
    expect([...steps.flatMap((step) => step.ids), ...rest.map((p) => p.id)].sort()).toEqual(list.map((t) => t.id).sort());
  }

  it.each(Array.from({ length: 63 }, (_, i) => i + 2))('scores a knockout of %i within 1..N', (n) => {
    let state = createKnockout(names(n), 0)!;
    for (let round = 1; !knockoutOver(state); round++) {
      expect(round).toBeLessThan(200);
      const id = readyMatches(state)[0]!;
      const seated = state.matches[id]!.players as [string, string];
      state = recordGame(state, id, round, playerResults({ kind: 'win', seat: 0, reason: 'x' }, seated, [0, 0]), 0);
    }
    for (let count = 2; count <= 6; count++) {
      expectValidStandings(lineUp(dealTeams(names(n), count), names(n))!, knockoutPlacements(state), 0);
    }
  });

  it('scores a race with a voided run', () => {
    const run = (playerId: string, timeMs: number, voided = false): RaceRun => ({ playerId, status: 'won', timeMs, voided, reach: 25, goal: 25 });
    const runs = [run('a', 10, true), run('b', 20), run('c', 30), run('d', 40)];
    const list = teams(team(RED, 'a', 'b'), team(BLUE, 'c', 'd'));
    const placements = racePlacements(raceStandings(KNIGHT_TOUR_ID, runs));
    expectValidStandings(list, placements, 1);
    const result = teamStandings(list, placements);
    expect(scores(result)).toEqual({ a: [null, 0], b: [1, 4], c: [2, 3], d: [3, 2] });
    expect(table(result)).toEqual([
      [BLUE, 1, 5],
      [RED, 2, 4],
    ]);
  });
});

describe('team texts', () => {
  const model = (list: Team[], online: string[], me = 'a'): TeamsModel => {
    const lookup: Lookup = (id) => ({ id, name: id, color: '#000', online: online.includes(id), mine: id === me });
    return { teams: list, players: ['a', 'b', 'c', 'd'], me, lookup, format: 'race', isHost: true, hostName: 'a' };
  };
  const apart = [team(RED, 'a'), team(BLUE, 'b')];

  it('tells which team is yours', () => {
    expect(teamStatus(model(apart, ['a']))).toBe('Estás en el equipo Rojo.');
    expect(teamStatus(model(apart, ['a'], 'c'))).toBe('Elige tu equipo.');
  });

  it('lists only connected players without a team', () => {
    expect(withoutTeam(model(apart, ['a', 'c']))).toEqual(['c']);
  });

  it.each([
    ['nobody missing', apart, ['a', 'b'], true, ''],
    ['one missing', apart, ['a', 'b', 'c'], true, 'Falta 1 persona por elegir: al abrir, entra donde haya menos gente.'],
    ['several missing', apart, ['a', 'b', 'c', 'd'], true, 'Faltan 2 personas por elegir: al abrir, entran donde haya menos gente.'],
    ['one connected', apart, ['a'], false, 'Para competir hacen falta al menos 2 personas conectadas.'],
    ['one team with people', [team(RED, 'a', 'c'), team(BLUE, 'b')], ['a', 'c'], false, 'Hacen falta al menos 2 equipos con alguien conectado.'],
  ])('hints about opening with %s', (_, list, online, open, hint) => {
    expect(canOpen(model(list, online))).toBe(open);
    expect(openingHint(model(list, online))).toBe(hint);
  });

  it('marks the own team in its lookup', () => {
    const lookup = teamsLookup(BLUE);
    expect(lookup(BLUE)).toEqual({ id: BLUE, name: 'Azul (tu equipo)', color: '#2f6fb3', online: true, mine: false });
    expect(lookup(RED).name).toBe('Rojo');
    expect(teamsLookup(null)(BLUE).name).toBe('Azul');
  });

  it('writes averages with a comma and two decimals at most', () => {
    expect([3, 2.5, 8 / 3, 16 / 3].map(averageText)).toEqual(['3 de promedio', '2,5 de promedio', '2,67 de promedio', '5,33 de promedio']);
  });

  const standing = (id: TeamId, place: number | null, ...members: string[]): TeamStanding => ({
    id,
    place,
    points: 0,
    average: 0,
    members: members.map((member) => ({ id: member, place: null, points: 0 })),
  });

  it('announces the winner or the tie', () => {
    const one = [standing(RED, 1), standing(BLUE, 2)];
    expect(winnerText(one, RED)).toBe('¡Ganó tu equipo, el Rojo!');
    expect(winnerText(one, BLUE)).toBe('Ganó el equipo Rojo');
    expect(winnerText(one, null)).toBe('Ganó el equipo Rojo');
    expect(winnerText([standing(RED, null), standing(BLUE, null)], null)).toBe('Ningún equipo sumó puntos');
    const two = [standing(RED, 1), standing(BLUE, 1), standing(ORANGE, 3)];
    expect(winnerText(two, RED)).toBe('Empatan en el 1.º: Rojo y Azul');
    expect(winnerText([...two.slice(0, 2), standing(ORANGE, 1)], null)).toBe('Empatan en el 1.º: Rojo, Azul y Naranja');
  });

  it('explains the scoring with the number of participants', () => {
    expect(scoringNote([standing(RED, 1, 'a', 'b'), standing(BLUE, 2, 'c', 'd', 'e')])).toBe(
      'El 1.º suma 5 puntos, uno por participante, y cada puesto siguiente, uno menos. Con el mismo promedio, gana el equipo con el integrante mejor ubicado.',
    );
  });
});
