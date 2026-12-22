import { MAX_TEAMS, MIN_TEAMS, TEAM_IDS, lineUp, teamOf, type Team, type TeamId } from '../../shared/competition/teams';
import type { CompetitionFormat } from '../../shared/protocol';
import { h } from '../dom';
import { avatar, countText, shownName, type Lookup } from './competitors';
import { primaryClass, secondaryClass } from './types';

export interface TeamsModel {
  teams: readonly Team[];
  // Everyone in the room, connected or not.
  players: readonly string[];
  me: string;
  lookup: Lookup;
  format: CompetitionFormat;
  // Only whoever runs the room says how many teams there are, deals them and opens the competition.
  isHost: boolean;
  hostName: string;
}

export interface TeamsActions {
  join(team: TeamId | null): void;
  resize(count: number): void;
  deal(): void;
  open(): void;
  cancel(): void;
}

export interface TeamsView {
  el: HTMLElement;
  render(model: TeamsModel): void;
}

export const TEAM_LOOKS: Record<TeamId, { name: string; color: string }> = {
  'team-red': { name: 'Rojo', color: '#c8352a' },
  'team-blue': { name: 'Azul', color: '#2f6fb3' },
  'team-orange': { name: 'Naranja', color: '#a85a12' },
  'team-green': { name: 'Verde', color: '#2f7a5a' },
  'team-purple': { name: 'Morado', color: '#7a4fb0' },
  'team-gray': { name: 'Gris', color: '#5a5f6b' },
};

export function teamsLookup(mine: TeamId | null): Lookup {
  return (id) => {
    const { name, color } = TEAM_LOOKS[id as TeamId];
    return { id, name: id === mine ? `${name} (tu equipo)` : name, color, online: true, mine: false };
  };
}

// Each player in the color of their team; whoever has none keeps their own.
export function inTeamColors(lookup: Lookup, teams: readonly Team[] | null | undefined): Lookup {
  if (!teams) return lookup;
  return (id) => {
    const team = teamOf(teams, id);
    return team ? { ...lookup(id), color: TEAM_LOOKS[team].color } : lookup(id);
  };
}

function connected({ players, lookup }: TeamsModel): string[] {
  return players.filter((id) => lookup(id).online);
}

export function withoutTeam(model: TeamsModel): string[] {
  return connected(model).filter((id) => teamOf(model.teams, id) === null);
}

export function canOpen(model: TeamsModel): boolean {
  return lineUp(model.teams, connected(model)) !== null;
}

export function teamStatus({ teams, me }: TeamsModel): string {
  const mine = teamOf(teams, me);
  return mine ? `Estás en el equipo ${TEAM_LOOKS[mine].name}.` : 'Elige tu equipo.';
}

export function openingHint(model: TeamsModel): string {
  if (connected(model).length < MIN_TEAMS) return 'Para competir hacen falta al menos 2 personas conectadas.';
  if (!canOpen(model)) return 'Hacen falta al menos 2 equipos con alguien conectado.';
  const waiting = withoutTeam(model).length;
  if (waiting === 0) return '';
  return waiting === 1
    ? 'Falta 1 persona por elegir: al abrir, entra donde haya menos gente.'
    : `Faltan ${waiting} personas por elegir: al abrir, entran donde haya menos gente.`;
}

export function teamsView(actions: TeamsActions): TeamsView {
  let mine: TeamId | null = null;

  const status = h('p', { class: 'font-semibold', role: 'status' });
  const counts = Array.from({ length: MAX_TEAMS - MIN_TEAMS + 1 }, (_, i) => {
    const count = MIN_TEAMS + i;
    return { count, button: h('button', { type: 'button', onclick: () => actions.resize(count) }, String(count)) };
  });
  const controls = h(
    'div',
    { class: 'flex flex-wrap items-center gap-3 rounded-2xl bg-paper p-3' },
    h('span', { class: 'font-semibold', id: 'team-count' }, 'Cuántos equipos'),
    h('div', { class: 'flex flex-wrap gap-2', role: 'group', 'aria-labelledby': 'team-count' }, counts.map(({ button }) => button)),
    h('button', { type: 'button', class: secondaryClass, onclick: () => actions.deal() }, 'Repartir al azar'),
  );
  // Built once: redrawing a button on every message would drop taps and focus.
  const cards = TEAM_IDS.map((id) => {
    const { name, color } = TEAM_LOOKS[id];
    const size = h('span', { class: 'flex-none text-sm font-semibold' });
    const members = h('ul', { class: 'flex flex-1 flex-col gap-1.5 px-3.5' });
    const button = h('button', { type: 'button', class: secondaryClass, onclick: () => actions.join(mine === id ? null : id) });
    const top = h('div', { class: 'flex items-center justify-between gap-2 px-3.5 py-2 text-white' }, h('h2', { class: 'font-display text-xl font-semibold' }, name), size);
    top.style.background = color;
    const el = h('li', { class: 'flex min-w-0 flex-col gap-3 overflow-hidden rounded-2xl border bg-white' }, top, members, h('div', { class: 'grid px-3.5 pb-3.5' }, button));
    return { id, el, size, members, button };
  });
  const waitingTitle = h('h2', { class: 'font-display text-lg font-semibold' }, 'Sin equipo');
  const waiting = h('ul', { class: 'flex flex-wrap gap-x-4 gap-y-2' });
  const hint = h('p', { class: 'text-sm text-muted empty:hidden' });
  const openButton = h('button', { type: 'button', class: primaryClass, onclick: () => actions.open() });
  const cancelButton = h('button', { type: 'button', class: secondaryClass, onclick: () => actions.cancel() }, 'Jugar sin equipos');
  const el = h(
    'section',
    { class: '@container flex min-w-0 flex-col gap-4', 'aria-label': 'Equipos' },
    h(
      'div',
      {},
      h('h1', { class: 'font-display text-3xl font-bold sm:text-4xl' }, 'Equipos'),
      h('p', { class: 'text-sm text-muted' }, 'Cada integrante suma puntos por su puesto y gana el equipo con mejor promedio.'),
    ),
    controls,
    status,
    h('ul', { class: 'grid gap-3 @md:grid-cols-2 @3xl:grid-cols-3' }, cards.map((card) => card.el)),
    h('div', { class: 'flex flex-col gap-2' }, waitingTitle, waiting),
    hint,
    h('div', { class: 'flex flex-wrap gap-2' }, openButton, cancelButton),
  );

  function drawPlayer(id: string, lookup: Lookup): HTMLElement {
    const who = lookup(id);
    return h(
      'li',
      { class: `flex min-w-0 items-center gap-2 ${who.online ? '' : 'opacity-60'}` },
      avatar(who, 'size-7 text-xs'),
      h('span', { class: `min-w-0 truncate ${who.mine ? 'font-bold' : 'font-semibold'}` }, shownName(who)),
      !who.online && h('span', { class: 'flex-none text-sm text-muted' }, 'desconectado'),
    );
  }

  function render(model: TeamsModel): void {
    mine = teamOf(model.teams, model.me);
    const text = teamStatus(model);
    if (status.textContent !== text) status.textContent = text;
    controls.hidden = !model.isHost;
    for (const { count, button } of counts) {
      const current = count === model.teams.length;
      button.setAttribute('aria-pressed', String(current));
      button.className = `min-h-11 min-w-11 rounded-full border px-3.5 font-semibold ${current ? 'border-ink bg-ink text-white' : 'border-field bg-white text-ink'}`;
    }
    for (const card of cards) {
      const team = model.teams.find(({ id }) => id === card.id);
      card.el.hidden = !team;
      if (!team) continue;
      const own = mine === card.id;
      card.el.classList.toggle('border-accent', own);
      card.el.classList.toggle('shadow-[inset_0_0_0_1px_#c8352a]', own);
      card.el.classList.toggle('border-line', !own);
      card.size.textContent = countText(team.members.length, 'integrante', 'integrantes');
      card.members.replaceChildren(...team.members.map((id) => drawPlayer(id, model.lookup)));
      card.button.textContent = `${own ? 'Salir' : 'Entrar'} ${own ? 'del' : 'al'} equipo ${TEAM_LOOKS[card.id].name}`;
    }
    const left = withoutTeam(model);
    waiting.replaceChildren(...left.map((id) => drawPlayer(id, model.lookup)));
    waitingTitle.hidden = left.length === 0;
    hint.textContent = model.isHost ? openingHint(model) : `${model.hostName} abre la competencia.${mine ? '' : ' Si no eliges, entras donde haya menos gente.'}`;
    openButton.hidden = !model.isHost;
    cancelButton.hidden = !model.isHost;
    openButton.disabled = !canOpen(model);
    openButton.textContent = model.format === 'race' ? 'Abrir carrera por equipos' : 'Abrir eliminatoria por equipos';
  }

  return { el, render };
}
