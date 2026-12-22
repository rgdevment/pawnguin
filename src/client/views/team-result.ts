import { podium } from '../../shared/competition/podium';
import { teamOf, teamPlacements, type MemberResult, type TeamId, type TeamStanding } from '../../shared/competition/teams';
import { h } from '../dom';
import { countText, placeText, shownName, type Lookup } from './competitors';
import { podiumView } from './podium';
import { TEAM_LOOKS, teamsLookup } from './teams';

export interface TeamResultModel {
  // What was played: "Sala ABCD · Ajedrez".
  context: string;
  standings: readonly TeamStanding[];
  me: string;
  lookup: Lookup;
  // How a player did, in the terms of the game: a time, squares or matches won.
  detail(id: string): string;
  canRepeat: boolean;
  hostName: string;
}

export interface TeamResultView {
  el: HTMLElement;
  render(model: TeamResultModel): void;
}

export function averageText(average: number): string {
  return `${average.toLocaleString('es', { maximumFractionDigits: 2 })} de promedio`;
}

export function pointsText(points: number): string {
  return countText(points, 'punto', 'puntos');
}

export function winnerText(standings: readonly TeamStanding[], mine: TeamId | null): string {
  const winners = standings.filter((team) => team.place === 1);
  const names = winners.map((team) => TEAM_LOOKS[team.id].name);
  if (names.length === 0) return 'Ningún equipo sumó puntos';
  if (names.length > 1) return `Empatan en el 1.º: ${new Intl.ListFormat('es').format(names)}`;
  return winners[0]?.id === mine ? `¡Ganó tu equipo, el ${names[0]}!` : `Ganó el equipo ${names[0]}`;
}

export function scoringNote(standings: readonly TeamStanding[]): string {
  const competitors = standings.reduce((sum, team) => sum + team.members.length, 0);
  return `El 1.º suma ${pointsText(competitors)}, uno por participante, y cada puesto siguiente, uno menos. Con el mismo promedio, gana el equipo con el integrante mejor ubicado.`;
}

export function teamResultView(actions: { repeat(): void; back(): void }): TeamResultView {
  const winner = h('p', { class: 'font-display text-2xl font-bold sm:text-3xl', role: 'status' });
  const result = podiumView(actions);
  const list = h('ol', { class: 'grid gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3' });
  const el = h(
    'section',
    { class: '@container flex min-w-0 flex-col gap-4', 'aria-label': 'Resultado por equipos' },
    winner,
    result.el,
    h('h2', { class: 'font-display text-xl font-semibold' }, 'Lo que sumó cada integrante'),
    list,
  );

  function drawMember(member: MemberResult, { lookup, detail }: TeamResultModel): HTMLElement {
    const who = lookup(member.id);
    const place = member.place === null ? 'sin puesto' : placeText(member.place);
    return h(
      'li',
      { class: `flex min-h-12 items-center gap-3 px-3.5 py-1.5 ${who.mine ? 'bg-[#fbecea]' : ''}` },
      h(
        'span',
        { class: 'min-w-0 flex-1' },
        h('span', { class: 'block truncate font-semibold' }, shownName(who)),
        h('span', { class: 'block text-sm text-muted' }, [place, detail(member.id)].filter(Boolean).join(' · ')),
      ),
      h('span', { class: 'flex-none font-semibold tabular-nums' }, pointsText(member.points)),
    );
  }

  function drawTeam(team: TeamStanding, model: TeamResultModel): HTMLElement {
    const { name, color } = TEAM_LOOKS[team.id];
    const top = h(
      'div',
      { class: 'flex items-baseline gap-2 px-3.5 py-2 text-white' },
      h('span', { class: 'flex-none font-display text-xl font-bold' }, placeText(team.place)),
      h('h3', { class: 'min-w-0 flex-1 font-display text-xl font-semibold' }, name),
      h('span', { class: 'flex-none font-semibold' }, averageText(team.average)),
    );
    top.style.background = color;
    return h(
      'li',
      { class: 'flex min-w-0 flex-col overflow-hidden rounded-2xl border border-line bg-white' },
      top,
      h('ul', { class: 'flex-1 divide-y divide-line' }, team.members.map((member) => drawMember(member, model))),
      h('p', { class: 'bg-paper px-3.5 py-2 text-sm text-muted' }, `${pointsText(team.points)} entre ${countText(team.members.length, 'integrante', 'integrantes')}`),
    );
  }

  function render(model: TeamResultModel): void {
    const { standings } = model;
    const mine = teamOf(standings.map((team) => ({ id: team.id, members: team.members.map((member) => member.id) })), model.me);
    const averages = new Map<string, number>(standings.map((team) => [team.id, team.average]));
    const text = winnerText(standings, mine);
    if (winner.textContent !== text) winner.textContent = text;
    result.render({
      context: `${model.context} · ${countText(standings.length, 'equipo', 'equipos')}`,
      podium: podium(teamPlacements(standings)),
      unplaced: standings.filter((team) => team.place === null).map((team) => team.id),
      lookup: teamsLookup(mine),
      score: (id) => averageText(averages.get(id) ?? 0),
      note: scoringNote(standings),
      canRepeat: model.canRepeat,
      hostName: model.hostName,
    });
    list.replaceChildren(...standings.map((team) => drawTeam(team, model)));
  }

  return { el, render };
}
