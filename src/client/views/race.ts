import type { RacePhase, RaceRun, RaceStanding } from '../../shared/competition/race';
import { KNIGHT_TOUR_ID } from '../../shared/games/knight-tour';
import type { TrialGameId } from '../../shared/games/trials';
import { h } from '../dom';
import { avatar, countText, placeText, shownName, type Lookup } from './competitors';
import { formatTime } from './trial';
import type { ViewContext } from './types';

export type RaceRow = RaceStanding & { startedAt: number };

export interface RaceModel {
  game: TrialGameId;
  phase: RacePhase;
  standings: readonly RaceRow[];
  // In the room but still to start.
  waiting: readonly string[];
  lookup: Lookup;
}

export interface RaceView {
  el: HTMLElement;
  render(model: RaceModel): void;
  tick(): void;
}

export const RACE_NOTES: Record<TrialGameId, string> = {
  'knight-tour': 'Orden por casillas recorridas y, a igualdad, por tiempo.',
  'magic-square': 'Primero quien lo resuelve, por tiempo; después, por líneas que suman bien.',
};

const PHASES: Record<RacePhase, string> = {
  waiting: 'Empieza cuando alguien toque Empezar.',
  running: 'Orden provisional: puede cambiar mientras alguien juegue.',
  over: 'Carrera terminada.',
};

// Tenths tell apart two players who finish in the same second.
export function finishTime(ms: number): string {
  return `${formatTime(ms)},${Math.floor((Math.max(0, ms) % 1000) / 100)}`;
}

function reachText(game: TrialGameId, { reach, goal }: RaceRun): string {
  return game === KNIGHT_TOUR_ID ? countText(reach, 'casilla', 'casillas') : `${reach} de ${countText(goal, 'línea', 'líneas')}`;
}

export function runScore(game: TrialGameId, run: RaceRun): string {
  if (run.voided) return 'no válido';
  if (run.status !== 'won') return reachText(game, run);
  const time = finishTime(run.timeMs ?? 0);
  return game === KNIGHT_TOUR_ID ? `${reachText(game, run)} · ${time}` : time;
}

export function runNote(game: TrialGameId, run: RaceRun): string {
  if (run.voided) return 'no válido';
  if (run.status === 'won') return 'terminó';
  const ending = { playing: '', stuck: ' · sin salida', quit: ' · se rindió' }[run.status];
  return reachText(game, run) + ending;
}

export function leaderText({ standings, lookup, phase }: RaceModel): string {
  const leaders = standings.filter((s) => s.place === 1 && s.run.status === 'won').map((s) => lookup(s.run.playerId));
  if (leaders.length === 0) return '';
  const names = leaders.map((who) => (who.mine ? 'tú' : who.name)).join(' y ');
  if (phase === 'over') return leaders.length > 1 ? `Empatan en el 1.º: ${names}` : leaders[0]?.mine ? '¡Ganaste la carrera!' : `Ganó ${names}`;
  return `En el 1.º: ${names}`;
}

export function raceView({ serverNow }: Pick<ViewContext, 'serverNow'>): RaceView {
  let clocks: { el: HTMLElement; startedAt: number }[] = [];
  const phase = h('p', { class: 'text-sm text-muted' });
  const leader = h('p', { class: 'font-semibold empty:hidden', 'aria-live': 'polite' });
  const list = h('ol', { class: 'flex flex-col gap-2', 'aria-label': 'Orden de la carrera' });
  const note = h('p', { class: 'text-sm text-muted' });
  const el = h(
    'section',
    { class: 'flex min-w-0 flex-col gap-3', 'aria-label': 'Carrera' },
    h('div', {}, h('h2', { class: 'font-display text-xl font-semibold' }, 'Carrera'), phase),
    leader,
    list,
    note,
  );

  function drawRow(model: RaceModel, id: string, row?: RaceRow): HTMLElement {
    const who = model.lookup(id);
    const run = row?.run;
    const place = row?.place ?? null;
    const time = h('span', { class: `flex-none font-display text-xl font-bold tabular-nums ${run?.voided ? 'text-muted line-through' : ''}` });
    if (!run || !row) time.textContent = '—';
    else if (run.status === 'playing') clocks.push({ el: time, startedAt: row.startedAt });
    else time.textContent = finishTime(run.timeMs ?? 0);
    const percent = run && run.goal > 0 ? Math.round((run.reach / run.goal) * 100) : 0;
    const bar = h('div', { class: 'h-2 rounded-full' });
    bar.style.width = `${percent}%`;
    bar.style.background = who.color;
    return h(
      'li',
      { class: `flex items-center gap-2.5 rounded-2xl p-3 ${who.mine ? 'bg-[#fbecea] shadow-[inset_0_0_0_2px_#c8352a]' : 'bg-paper'} ${who.online ? '' : 'opacity-60'}` },
      h('span', { class: `w-[2em] flex-none text-center font-display text-xl font-bold ${place === 1 ? 'text-accent' : 'text-muted'}` }, placeText(place)),
      h(
        'div',
        { class: 'flex min-w-0 flex-1 flex-col gap-2' },
        h('div', { class: 'flex items-center gap-2.5' }, avatar(who, 'size-8 text-sm'), h('span', { class: 'min-w-0 flex-1 truncate font-semibold' }, shownName(who)), time),
        h(
          'div',
          { class: 'flex items-center gap-2.5' },
          h('div', { class: 'h-2 flex-1 overflow-hidden rounded-full bg-line', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent, 'aria-label': `Avance de ${who.name}` }, bar),
          h('span', { class: 'flex-none text-right text-sm text-muted' }, [run ? runNote(model.game, run) : 'sin empezar', who.online ? '' : 'desconectado'].filter(Boolean).join(' · ')),
        ),
      ),
    );
  }

  function render(model: RaceModel): void {
    clocks = [];
    phase.textContent = PHASES[model.phase];
    const text = leaderText(model);
    if (leader.textContent !== text) leader.textContent = text;
    note.textContent = RACE_NOTES[model.game];
    list.replaceChildren(...model.standings.map((row) => drawRow(model, row.run.playerId, row)), ...model.waiting.map((id) => drawRow(model, id)));
    tick();
  }

  function tick(): void {
    for (const clock of clocks) clock.el.textContent = formatTime(serverNow() - clock.startedAt);
  }

  return { el, render, tick };
}
