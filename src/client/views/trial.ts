import type { PublicAttempt, PublicState, PublicTrial } from '../../shared/protocol';
import type { TrialBoard } from '../../shared/games/trials';
import { raceStandings } from '../../shared/competition/race';
import { h } from '../dom';
import { playersLookup } from './competitors';
import { groupMarksView } from './group-marks';
import { raceView } from './race';
import { inTeamColors } from './teams';
import { colorOf, darkClass, nameOf, primaryClass, secondaryClass, type GameView, type ViewContext } from './types';

type RaceCompetition = Extract<PublicState['competition'], { format: 'race' }>;

export interface TrialBoardView {
  el: HTMLElement;
  render(board: TrialBoard, playing: boolean): void;
}

export interface TrialSpec {
  title: string;
  listTitle: string;
  subtitle(trial: PublicTrial): string;
  startHint(trial: PublicTrial): string;
  board(ctx: ViewContext): TrialBoardView;
  progress(attempt: PublicAttempt): string;
  ending(attempt: PublicAttempt): string;
}

export function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const mm = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const ss = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function trialView(ctx: ViewContext, spec: TrialSpec): GameView {
  let state: PublicState | null = null;
  let me = '';
  let live: { el: HTMLElement; startedAt: number }[] = [];

  const clock = h('p', { class: 'font-display text-3xl leading-none font-bold text-accent tabular-nums sm:text-4xl', 'aria-live': 'off' }, '00:00');
  const subtitle = h('p', { class: 'text-sm text-muted' });
  const startHint = h('p', { class: 'text-muted' });
  const startButton = h('button', { type: 'button', class: primaryClass }, 'Empezar mi intento');
  startButton.addEventListener('click', () => ctx.send({ t: 'start' }) || ctx.toast('Sin conexión. Reintentando…'));
  const startPanel = h('div', { class: 'flex flex-col items-start gap-4 rounded-3xl bg-paper p-5' }, startHint, startButton);
  const boardView = spec.board(ctx);
  const ending = h('p', { class: 'text-lg font-semibold empty:hidden', 'aria-live': 'polite' });
  const quitButton = h('button', { type: 'button', class: secondaryClass }, 'Rendirme');
  quitButton.addEventListener('click', () => ctx.send({ t: 'quit' }));
  const playPanel = h('div', { class: 'flex flex-col gap-3' }, boardView.el, ending, h('div', { class: 'flex flex-wrap gap-2' }, quitButton));

  const list = h('ul', { class: 'flex flex-col gap-2' });
  const roundButton = h('button', { type: 'button', class: darkClass }, 'Nueva ronda');
  roundButton.addEventListener('click', () => ctx.send({ t: state?.mode === 'solo' ? 'start' : 'reset' }));
  const race = raceView(ctx);
  const records = groupMarksView();
  const listHeading = h('h2', { class: 'font-display text-xl font-semibold' }, spec.listTitle);
  const roundHint = h('p', { class: 'text-sm text-muted' });

  const el = h(
    'div',
    { class: 'grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem] xl:gap-8' },
    h(
      'div',
      { class: 'flex min-w-0 flex-col gap-4' },
      h(
        'div',
        { class: 'flex items-end justify-between gap-3' },
        h('div', { class: 'flex min-w-0 flex-col gap-1' }, h('h1', { class: 'font-display text-2xl leading-tight font-bold sm:text-4xl' }, spec.title), subtitle),
        h('div', { class: 'flex-none text-right' }, h('p', { class: 'text-sm text-muted' }, 'Tu tiempo'), clock),
      ),
      startPanel,
      playPanel,
    ),
    h(
      'section',
      { class: 'flex flex-col gap-3', 'aria-label': spec.listTitle },
      listHeading,
      list,
      race.el,
      roundButton,
      roundHint,
      records.el,
    ),
  );

  function myAttempt(trial: PublicTrial): PublicAttempt | undefined {
    return trial.attempts.find((a) => a.playerId === me);
  }

  function render(next: PublicState, myId: string): void {
    state = next;
    me = myId;
    const trial = next.trial;
    if (!trial) return;
    const mine = myAttempt(trial);
    const solo = next.mode === 'solo';
    subtitle.textContent = solo ? `A solas · tablero de ${trial.size}×${trial.size}, nuevo en cada intento` : spec.subtitle(trial);
    startHint.textContent = spec.startHint(trial);
    playPanel.hidden = mine === undefined || trial.mine === null;
    if (mine && trial.mine) boardView.render(trial.mine, mine.status === 'playing');
    quitButton.hidden = mine?.status !== 'playing';
    ending.textContent = mine && mine.status !== 'playing' ? spec.ending(mine) + (mine.voided ? ' Este intento no es válido.' : '') : '';

    const isHost = next.host === me;
    const racing = next.competition?.format === 'race' ? next.competition : null;
    const leftOut = racing?.teams !== undefined && !racing.entrants.includes(me);
    startPanel.hidden = mine !== undefined || leftOut || (racing?.closed ?? false);
    listHeading.hidden = solo || racing !== null;
    list.hidden = solo || racing !== null;
    race.el.hidden = racing === null;
    roundButton.textContent = solo ? 'Otro intento' : 'Nueva ronda';
    roundButton.hidden = solo ? mine === undefined || mine.status === 'playing' : !isHost || racing !== null;
    roundHint.textContent = solo
      ? ''
      : isHost
        ? 'Abre otra ronda con un tablero nuevo cuando todos terminen.'
        : `${nameOf(next, next.host)} abre la próxima ronda.`;
    roundHint.hidden = solo || racing !== null;
    records.el.hidden = solo;
    if (!solo) records.render(trial, me, playersLookup(next, me));
    if (racing) renderRace(next, trial, racing);
    else renderList(next, trial);
    tick();
  }

  function renderRace(next: PublicState, trial: PublicTrial, { entrants, closed, teams }: RaceCompetition): void {
    live = [];
    const startedAt = new Map(trial.attempts.map((a) => [a.playerId, a.startedAt]));
    const online = new Set(next.players.filter((p) => p.online).map((p) => p.id));
    race.render({
      game: trial.game,
      phase: closed ? 'over' : trial.attempts.length === 0 ? 'waiting' : 'running',
      standings: raceStandings(trial.game, trial.attempts).map((s) => ({ ...s, startedAt: startedAt.get(s.run.playerId) ?? next.now })),
      waiting: closed ? [] : entrants.filter((id) => online.has(id) && !startedAt.has(id)),
      lookup: inTeamColors(playersLookup(next, me), teams),
    });
  }

  function renderList(next: PublicState, trial: PublicTrial): void {
    live = [];
    const byPlayer = new Map(trial.attempts.map((a) => [a.playerId, a]));
    const shown = next.players.filter((p) => byPlayer.has(p.id) || p.online);
    list.replaceChildren(
      ...shown.map((player) => {
        const attempt = byPlayer.get(player.id);
        const color = colorOf(next, player.id);
        const time = h('span', { class: `font-display text-xl font-bold tabular-nums ${attempt?.voided ? 'text-muted line-through' : ''}` });
        if (!attempt) time.textContent = '—';
        else if (attempt.status === 'playing') live.push({ el: time, startedAt: attempt.startedAt });
        else time.textContent = formatTime(attempt.timeMs ?? 0);
        const pct = attempt ? Math.round((attempt.done / attempt.total) * 100) : 0;
        const bar = h('div', { class: 'h-2 rounded-full' });
        bar.style.width = `${pct}%`;
        bar.style.background = color;
        const avatar = h('span', { class: 'flex size-8 flex-none items-center justify-center rounded-full text-sm font-semibold text-white', 'aria-hidden': 'true' }, Array.from(player.name)[0]?.toUpperCase() ?? '?');
        avatar.style.background = color;
        const note = !attempt ? 'sin empezar' : attempt.voided ? 'no válido' : spec.progress(attempt);
        return h(
          'li',
          { class: `flex flex-col gap-2 rounded-2xl p-3 ${player.id === me ? 'bg-[#fbecea] shadow-[inset_0_0_0_2px_#c8352a]' : 'bg-paper'} ${player.online ? '' : 'opacity-60'}` },
          h('div', { class: 'flex items-center gap-2.5' }, avatar, h('span', { class: 'min-w-0 flex-1 truncate font-semibold' }, player.id === me ? `${player.name} (tú)` : player.name), time),
          h(
            'div',
            { class: 'flex items-center gap-2.5' },
            h('div', { class: 'h-2 flex-1 overflow-hidden rounded-full bg-line', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': `Avance de ${player.name}` }, bar),
            h('span', { class: 'min-w-[8.5em] text-right text-sm text-muted' }, note),
          ),
        );
      }),
    );
  }

  function tick(): void {
    const trial = state?.trial;
    if (!trial) return;
    const now = ctx.serverNow();
    for (const entry of live) entry.el.textContent = formatTime(now - entry.startedAt);
    race.tick();
    const mine = myAttempt(trial);
    clock.textContent = !mine ? '00:00' : mine.status === 'playing' ? formatTime(now - mine.startedAt) : formatTime(mine.timeMs ?? 0);
  }

  return { el, render, tick };
}
