import {
  START_LIMIT_MS,
  finalMatch,
  isReady,
  knockoutOver,
  knockoutPlacements,
  knockoutRounds,
  readyMatchOf,
  thirdPlaceMatch,
  winnerOf,
  type KnockoutMatch,
  type KnockoutState,
  type Side,
} from '../../shared/competition/knockout';
import { otherSeat } from '../../shared/games/two-player';
import { h } from '../dom';
import { countText, placeText, shownName, type Lookup } from './competitors';
import { formatTime } from './trial';
import { primaryClass, secondaryClass, type ViewContext } from './types';

export interface KnockoutModel {
  // The game's name, as the room shows it.
  game: string;
  knockout: KnockoutState;
  // Matches with a game being played right now.
  live: ReadonlySet<number>;
  me: string;
  lookup: Lookup;
}

export interface KnockoutView {
  el: HTMLElement;
  render(model: KnockoutModel): void;
  tick(): void;
}

const CONFIRM_MS = 4000;

export function roundName(matches: number): string {
  return { 1: 'Final', 2: 'Semifinales', 4: 'Cuartos de final', 8: 'Octavos de final', 16: 'Dieciseisavos' }[matches] ?? `Ronda de ${matches * 2}`;
}

export function matchText(match: KnockoutMatch, live: boolean): string {
  switch (match.decision) {
    case 'game':
      return match.games.length > 1 ? 'Decidida en la revancha' : 'Terminada';
    case 'time':
      return 'Dos tablas: pasa quien usó menos tiempo';
    case 'lot':
      return 'Dos tablas y mismo tiempo: decide el sorteo';
    case 'withdrawal':
      return 'Decidida por abandono';
    case 'no-show':
      return 'Decidida: no empezó a tiempo';
    case 'bye':
      return 'Pasa directo';
    case null:
      if (!isReady(match)) return 'Por definir';
      if (live) return match.games.length > 0 ? 'Revancha en juego' : 'En juego';
      return match.games.length > 0 ? 'Tablas: falta la revancha' : 'Por empezar';
  }
}

export function myStatus({ knockout, live, me, lookup }: KnockoutModel): string {
  if (!knockout.entrants.includes(me)) return '';
  if (winnerOf(knockout.matches[finalMatch(knockout)]) === me) return '¡Ganaste la eliminatoria!';
  if (knockoutOver(knockout)) return '';
  if (knockout.withdrawn.includes(me)) return 'Abandonaste la eliminatoria.';
  const id = readyMatchOf(knockout, me);
  const match = id === null ? undefined : knockout.matches[id];
  if (id !== null && match) {
    const rival = match.players[otherSeat(match.players.indexOf(me) as Side)];
    const name = rival ? lookup(rival).name : 'tu rival';
    return live.has(id) ? `Estás jugando con ${name}.` : `Te toca jugar con ${name}.`;
  }
  const place = knockoutPlacements(knockout).find((p) => p.id === me)?.place;
  return place ? `Quedaste en ${placeText(place)} lugar. Puedes mirar las otras partidas.` : 'Sigues en juego: espera a tu próximo rival.';
}

export function knockoutView({ serverNow }: Pick<ViewContext, 'serverNow'>, actions: { open(matchId: number): void; leave(): void }): KnockoutView {
  let shown = '';
  let deadlines: { el: HTMLElement; at: number }[] = [];
  let myMatch: number | null = null;
  let confirming = false;
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;

  const subtitle = h('p', { class: 'text-sm text-muted' });
  const status = h('p', { class: 'min-w-0 flex-1 font-semibold', role: 'status' });
  const playButton = h('button', { type: 'button', class: `${primaryClass} flex-none`, onclick: () => myMatch !== null && actions.open(myMatch) }, 'Jugar');
  const statusBar = h('div', { class: 'flex min-h-16 flex-wrap items-center gap-3 rounded-xl bg-[#fbecea] px-4 py-2' }, status, playButton);
  const rounds = h('div', { class: 'flex flex-col gap-6 @3xl:flex-row @3xl:gap-6 @3xl:overflow-x-auto @3xl:pb-2' });
  const thirdSlot = h('div', { class: 'flex flex-col gap-2 @3xl:max-w-60' });
  const leaveButton = h('button', { type: 'button', class: `${secondaryClass} self-start`, onclick: () => leave() });
  const el = h(
    'section',
    { class: '@container flex min-w-0 flex-col gap-4', 'aria-label': 'Eliminatoria' },
    h('div', {}, h('h1', { class: 'font-display text-3xl font-bold sm:text-4xl' }, 'Eliminatoria'), subtitle),
    statusBar,
    rounds,
    thirdSlot,
    leaveButton,
  );

  function leave(): void {
    const confirmed = confirming;
    setConfirming(!confirmed);
    if (confirmed) actions.leave();
  }

  function setConfirming(on: boolean): void {
    clearTimeout(confirmTimer);
    confirming = on;
    if (on) confirmTimer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    leaveButton.textContent = on ? '¿Abandonar? Toca otra vez' : 'Abandonar la eliminatoria';
  }

  function drawPlayer(model: KnockoutModel, match: KnockoutMatch, side: Side, prize: string): HTMLElement {
    const id = match.players[side];
    const who = id === null ? null : model.lookup(id);
    const won = match.winner === side;
    const lost = match.winner !== null && !won;
    const dot = h('span', { class: 'size-2.5 flex-none rounded-full bg-field', 'aria-hidden': 'true' });
    if (who) dot.style.background = who.color;
    return h(
      'li',
      { class: `flex min-h-9 items-center gap-2 px-3 ${who?.mine ? 'bg-[#fbecea]' : ''}` },
      dot,
      h('span', { class: `min-w-0 flex-1 truncate ${won ? 'font-bold' : who ? 'font-semibold' : 'text-muted'} ${lost ? 'text-muted' : ''}` }, who ? shownName(who) : 'Por definir'),
      won && h('span', { class: 'flex-none text-sm font-semibold text-[#2f7a5a]' }, prize),
    );
  }

  function drawMatch(model: KnockoutModel, id: number, title: string, prize = 'pasa'): HTMLElement {
    const match = model.knockout.matches[id] as KnockoutMatch;
    const live = model.live.has(id);
    const ready = isReady(match);
    const mine = ready && match.players.includes(model.me);
    const sides = ([0, 1] as const).filter((side) => match.decision !== 'bye' || match.players[side] !== null);
    const clock = h('span', { class: 'font-semibold tabular-nums' });
    if (ready && !live) deadlines.push({ el: clock, at: match.readyAt + START_LIMIT_MS });
    const names = match.players.map((player) => (player ? model.lookup(player).name : 'por definir')).join(' y ');
    return h(
      'article',
      { class: `overflow-hidden rounded-2xl border bg-white ${mine ? 'border-accent shadow-[inset_0_0_0_1px_#c8352a]' : 'border-line'}`, 'aria-label': title },
      h('ul', { class: 'divide-y divide-line' }, sides.map((side) => drawPlayer(model, match, side, prize))),
      h(
        'div',
        { class: 'flex flex-wrap items-center justify-between gap-x-2 bg-paper px-3 py-1.5 text-[13px] text-muted' },
        h('span', {}, matchText(match, live), ready && !live && ' · ', ready && !live && clock),
        (live || mine) &&
          h('button', { type: 'button', class: 'min-h-11 rounded-lg px-2 font-semibold text-accent underline', 'aria-label': `${mine ? 'Jugar' : 'Mirar'} la partida: ${names}`, onclick: () => actions.open(id) }, mine ? 'Jugar' : 'Mirar'),
      ),
    );
  }

  // On wide screens each pair of matches is joined to the one its winners meet in.
  function slotClass(index: number, isFirst: boolean, isLast: boolean): string {
    const into = isFirst ? '' : "@3xl:before:absolute @3xl:before:top-1/2 @3xl:before:-left-3 @3xl:before:w-3 @3xl:before:border-t @3xl:before:border-field @3xl:before:content-['']";
    const out = isLast
      ? ''
      : `@3xl:after:absolute @3xl:after:-right-3 @3xl:after:h-1/2 @3xl:after:w-3 @3xl:after:border-r @3xl:after:border-field @3xl:after:content-[''] ${
          index % 2 === 0 ? '@3xl:after:top-1/2 @3xl:after:border-t' : '@3xl:after:bottom-1/2 @3xl:after:border-b'
        }`;
    return `relative @3xl:flex @3xl:py-1 @3xl:flex-1 @3xl:flex-col @3xl:justify-center ${into} ${out}`;
  }

  function render(model: KnockoutModel): void {
    const { knockout } = model;
    // Rebuilding the cards on every move of any match would drop taps and focus.
    const next = JSON.stringify([model.game, model.me, knockout, [...model.live], knockout.entrants.map(model.lookup)]);
    if (next === shown) return;
    shown = next;
    deadlines = [];
    subtitle.textContent = `${model.game} · ${countText(knockout.entrants.length, 'jugador', 'jugadores')}`;
    const text = myStatus(model);
    if (status.textContent !== text) status.textContent = text;
    statusBar.hidden = text === '';
    myMatch = readyMatchOf(knockout, model.me);
    playButton.hidden = myMatch === null;
    const columns = knockoutRounds(knockout);
    rounds.replaceChildren(
      ...columns.map((ids, column) => {
        const name = roundName(ids.length);
        const byes = ids.flatMap((id) => {
          const match = knockout.matches[id];
          const player = match?.decision === 'bye' ? winnerOf(match) : null;
          return player ? [shownName(model.lookup(player))] : [];
        });
        return h(
          'section',
          { class: 'flex min-w-0 flex-col gap-2 @3xl:min-w-44 @3xl:flex-1', 'aria-label': name },
          h('h2', { class: 'font-display text-lg font-semibold' }, name),
          h(
            'ul',
            { class: 'flex flex-1 flex-col gap-2 @3xl:gap-0' },
            ids.map((id, i) => {
              const match = ids.length === 1 ? drawMatch(model, id, name, 'gana') : drawMatch(model, id, `${name}, partida ${i + 1}`);
              const isBye = knockout.matches[id]?.decision === 'bye';
              return h('li', { class: `${slotClass(i, column === 0, column === columns.length - 1)} ${isBye ? 'hidden' : ''}` }, match);
            }),
          ),
          byes.length > 0 && h('p', { class: 'text-sm text-muted @3xl:hidden' }, `Pasan directo: ${byes.join(', ')}.`),
        );
      }),
    );
    const third = thirdPlaceMatch(knockout);
    thirdSlot.replaceChildren(...(third === null ? [] : [h('h2', { class: 'font-display text-lg font-semibold' }, 'Por el 3.º'), drawMatch(model, third, 'Partida por el 3.º', '3.º')]));
    leaveButton.hidden = knockoutOver(knockout) || !stillIn(model);
    if (leaveButton.hidden && confirming) setConfirming(false);
    tick();
  }

  function tick(): void {
    for (const { el: clock, at } of deadlines) clock.textContent = formatTime(at - serverNow());
  }

  setConfirming(false);
  return { el, render, tick };
}

function stillIn({ knockout, me }: KnockoutModel): boolean {
  return knockout.entrants.includes(me) && !knockout.withdrawn.includes(me) && knockout.matches.some((m) => m.winner === null && m.players.includes(me));
}
