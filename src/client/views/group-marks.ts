import { KNIGHT_TOUR_ID } from '../../shared/games/knight-tour';
import type { GroupMark, PublicTrial } from '../../shared/protocol';
import { h } from '../dom';
import { avatar, countText, placeText, shownName, type Lookup } from './competitors';
import { finishTime } from './race';

export interface GroupMarksView {
  el: HTMLElement;
  render(trial: PublicTrial, me: string, lookup: Lookup): void;
}

export function markText({ won, score, timeMs }: GroupMark): string {
  return won ? finishTime(timeMs) : `${countText(score ?? 0, 'casilla', 'casillas')} · ${finishTime(timeMs)}`;
}

export function leadersText(marks: readonly GroupMark[], lookup: Lookup): string {
  const leaders = marks.filter((mark) => mark.place === 1);
  const first = leaders[0];
  if (!first) return '';
  const names = leaders.map(({ playerId }) => lookup(playerId)).map((who) => (who.mine ? 'tú' : who.name));
  if (leaders.length > 1) return `Comparten el 1.º: ${names.join(' y ')}, con ${markText(first)}`;
  return `${names[0] === 'tú' ? 'Vas primero' : `Va primero ${names[0]}`}, con ${markText(first)}`;
}

export function groupMarksView(): GroupMarksView {
  const title = h('h2', { class: 'font-display text-xl font-semibold' });
  const leader = h('p', { class: 'text-sm text-muted' });
  const list = h('ol', { class: 'flex flex-col gap-1.5' });
  const others = h('ul', { class: 'flex flex-col gap-1 text-sm text-muted empty:hidden' });
  const el = h('section', { class: 'flex min-w-0 flex-col gap-2.5', 'aria-label': 'Mejores marcas del grupo' }, title, leader, list, others);

  function drawRow(mark: GroupMark, lookup: Lookup): HTMLElement {
    const who = lookup(mark.playerId);
    return h(
      'li',
      { class: `flex min-h-11 items-center gap-2.5 rounded-xl px-3 py-1.5 ${who.mine ? 'bg-[#fbecea]' : 'bg-paper'}` },
      h('span', { class: `w-[2em] flex-none font-display font-bold ${mark.place === 1 ? 'text-accent' : 'text-muted'}` }, placeText(mark.place)),
      avatar(who, 'size-7 text-xs'),
      h('span', { class: 'min-w-0 flex-1 truncate font-semibold' }, shownName(who)),
      h('span', { class: 'flex-none text-sm font-semibold tabular-nums' }, markText(mark)),
    );
  }

  function render(trial: PublicTrial, me: string, lookup: Lookup): void {
    const current = trial.records.find((of) => of.size === trial.size)?.marks ?? [];
    title.textContent = `Mejores marcas del grupo · ${trial.size}×${trial.size}`;
    leader.textContent =
      leadersText(current, lookup) || (trial.game === KNIGHT_TOUR_ID ? 'Nadie tiene marca en este tamaño todavía.' : 'Nadie lo ha resuelto en este tamaño todavía.');
    list.hidden = current.length === 0;
    list.replaceChildren(...current.map((mark) => drawRow(mark, lookup)));
    others.replaceChildren(
      ...trial.records
        .filter((of) => of.size !== trial.size)
        .map(({ size, marks }) => {
          const own = marks.find((mark) => mark.playerId === me && mark.place > 1);
          return h('li', {}, h('strong', { class: 'text-ink' }, `${size}×${size}`), ` · ${leadersText(marks, lookup)}`, own && ` · tú, ${placeText(own.place)} con ${markText(own)}`);
        }),
    );
  }

  return { el, render };
}
