import { dealTeams, joinTeam, lineUp, resizeTeams, teamOf, type Team } from '../shared/competition/teams';
import type { ClientMessage, RejectReason } from '../shared/protocol';
import { shuffled } from './random';

export type TeamsMessage = Extract<ClientMessage, { t: 'teams' | 'team' | 'deal' }>;

export interface Sender {
  playerId: string;
  isHost: boolean;
  online: readonly string[];
}

// The teams a message leaves, the very same ones if it changes nothing, or why it is turned away.
export function changeTeams(teams: Team[] | null, msg: TeamsMessage, { playerId, isHost, online }: Sender): Team[] | null | RejectReason {
  if (msg.t !== 'team' && !isHost) return 'not-host';
  if (msg.t === 'teams') {
    if (msg.count === 0) return null;
    return teams?.length === msg.count ? teams : resizeTeams(teams ?? [], msg.count);
  }
  if (!teams) return 'no-team';
  if (msg.t === 'deal') return dealTeams(shuffled(online), teams.length);
  if (msg.team !== null && !teams.some((team) => team.id === msg.team)) return 'no-team';
  return teamOf(teams, playerId) === msg.team ? teams : joinTeam(teams, playerId, msg.team);
}

export function drawLineUp(teams: readonly Team[], online: readonly string[]): Team[] | null {
  return lineUp(teams, shuffled(online));
}

// Whoever was placed at the opening stays in that team for the next round; the very same teams if everyone had chosen.
export function keepPlaced(teams: Team[], lined: readonly Team[]): Team[] {
  const placed = lined.flatMap(({ id, members }) => members.filter((member) => teamOf(teams, member) === null).map((member) => ({ id, member })));
  return placed.reduce((kept, { id, member }) => joinTeam(kept, member, id), teams);
}

// The room forgets absent players when it is full; their teams need no write of their own.
export function knownTeams(teams: readonly Team[] | null, playerIds: ReadonlySet<string>): Team[] | null {
  return teams && teams.map((team) => ({ ...team, members: team.members.filter((id) => playerIds.has(id)) }));
}
