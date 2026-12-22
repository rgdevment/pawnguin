import { rank, type Placement } from './podium';

export const TEAM_IDS = ['team-red', 'team-blue', 'team-orange', 'team-green', 'team-purple', 'team-gray'] as const;
export type TeamId = (typeof TEAM_IDS)[number];

export const MIN_TEAMS = 2;
export const MAX_TEAMS = TEAM_IDS.length;

export interface Team {
  id: TeamId;
  members: readonly string[];
}

export interface MemberResult {
  id: string;
  // Among the members of every team; null for whoever has none.
  place: number | null;
  points: number;
}

export interface TeamStanding {
  id: TeamId;
  // No place for a team where nobody has one.
  place: number | null;
  points: number;
  average: number;
  members: MemberResult[];
}

// Teams that go away leave their members without one.
export function resizeTeams(teams: readonly Team[], count: number): Team[] {
  const size = Math.min(MAX_TEAMS, Math.max(MIN_TEAMS, count));
  return TEAM_IDS.slice(0, size).map((id) => teams.find((team) => team.id === id) ?? { id, members: [] });
}

export function teamOf(teams: readonly Team[], playerId: string): TeamId | null {
  return teams.find((team) => team.members.includes(playerId))?.id ?? null;
}

// A null team only leaves the one the player had.
export function joinTeam(teams: readonly Team[], playerId: string, teamId: TeamId | null): Team[] {
  return teams.map((team) => {
    const others = team.members.filter((id) => id !== playerId);
    return { ...team, members: team.id === teamId ? [...others, playerId] : others };
  });
}

// `playerIds` come already drawn by lot.
export function dealTeams(playerIds: readonly string[], count: number): Team[] {
  const teams = resizeTeams([], count);
  return teams.map((team, i) => ({ ...team, members: playerIds.filter((_, turn) => turn % teams.length === i) }));
}

// The teams a competition opens with, fixed until it ends: a team that could drop a member would raise its average.
// Whoever chose none goes to the smallest one; `playerIds` are the players present, already drawn by lot.
export function lineUp(teams: readonly Team[], playerIds: readonly string[]): Team[] | null {
  const present = teams.map((team) => ({ ...team, members: team.members.filter((id) => playerIds.includes(id)) }));
  const chosen = present.filter((team) => team.members.length > 0);
  const open = chosen.length >= MIN_TEAMS ? chosen : present;
  const filled = playerIds.reduce<Team[]>((lined, id) => (teamOf(lined, id) ? lined : joinTeam(lined, id, smallest(lined))), open);
  const lined = filled.filter((team) => team.members.length > 0);
  return lined.length < MIN_TEAMS ? null : lined;
}

// The one place that says what a place is worth: with N competitors, N for the 1st, one less for each place after it and 0 without one.
export function pointsFor(place: number | null, competitors: number): number {
  return place === null ? 0 : competitors - place + 1;
}

// `placements` are the players', from any format. Teams go by average and, if equal, by their best placed member.
export function teamStandings(teams: readonly Team[], placements: readonly Placement[]): TeamStanding[] {
  const competitors = teams.flatMap((team) => team.members);
  // Whoever played without a team takes no place from those who have one.
  const placed = placements.filter((p) => competitors.includes(p.id));
  const places = new Map(placed.map((p) => [p.id, 1 + placed.filter((other) => other.place < p.place).length]));
  const results = teams.map(({ id, members }) => {
    const scored = members
      .map((member): MemberResult => {
        const place = places.get(member) ?? null;
        return { id: member, place, points: pointsFor(place, competitors.length) };
      })
      .sort((a, b) => b.points - a.points);
    const points = scored.reduce((sum, member) => sum + member.points, 0);
    return { id, points, average: points / members.length, members: scored };
  });
  const scoring = rank(results.filter((team) => team.points > 0), compareTeams).map(({ item, place }) => ({ ...item, place }));
  return [...scoring, ...results.filter((team) => team.points === 0).map((team) => ({ ...team, place: null }))];
}

export function teamPlacements(standings: readonly TeamStanding[]): Placement[] {
  return standings.flatMap(({ id, place }) => (place === null ? [] : [{ id, place }]));
}

function compareTeams(a: Omit<TeamStanding, 'place'>, b: Omit<TeamStanding, 'place'>): number {
  // Averages compared as fractions, so equal ones are exactly equal.
  const byAverage = b.points * a.members.length - a.points * b.members.length;
  return byAverage || (b.members[0]?.points ?? 0) - (a.members[0]?.points ?? 0);
}

function smallest(teams: readonly Team[]): TeamId | null {
  return teams.reduce<Team | null>((least, team) => (least && least.members.length <= team.members.length ? least : team), null)?.id ?? null;
}
