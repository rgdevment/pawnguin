import type { Podium, PodiumStep } from '../../shared/competition/podium';
import { h } from '../dom';
import { avatar, placeText, shownName, type Lookup } from './competitors';

export interface PodiumModel {
  // What was played: "Salto del caballo · 6 jugadores".
  context: string;
  podium: Podium;
  // Out of the table, such as attempts that are not valid.
  unplaced: readonly string[];
  lookup: Lookup;
  score(id: string): string;
  // How the order was decided.
  note: string;
  // Only whoever runs the room opens another one; the rest read who does.
  canRepeat: boolean;
  hostName: string;
}

export interface PodiumView {
  el: HTMLElement;
  render(model: PodiumModel): void;
}

const LOOKS: Record<PodiumStep['place'], { order: string; block: string; avatar: string; ring: string }> = {
  1: { order: 'order-2', block: 'h-42 @3xl:h-64 bg-[#f2b632]', avatar: 'size-16 text-2xl @3xl:size-20 @3xl:text-3xl', ring: '#f2b632' },
  2: { order: 'order-1', block: 'h-30 @3xl:h-46 bg-[#c3cad3]', avatar: 'size-13 text-xl @3xl:size-16 @3xl:text-2xl', ring: '#c3cad3' },
  3: { order: 'order-3', block: 'h-22 @3xl:h-34 bg-[#d08a5a]', avatar: 'size-12 text-lg @3xl:size-14 @3xl:text-xl', ring: '#d08a5a' },
};
const COLUMNS = ['', 'grid-cols-1', 'grid-cols-2', 'grid-cols-3'] as const;
const MAX_AVATARS = 3;
const focusClass = 'focus-visible:outline-[#f2b632]';

export function podiumView(actions: { repeat(): void; back(): void }): PodiumView {
  const context = h('p', { class: 'text-sm text-[#d6d8de] @3xl:text-[15px]' });
  const steps = h('ol', { 'aria-label': 'Podio' });
  const restTitle = h('h2', { class: 'font-display text-xl font-semibold' }, 'El resto de la tabla');
  const rest = h('ol', { class: 'rounded-2xl bg-[#2a2c32] px-3.5' });
  const note = h('p', { class: 'text-sm text-[#d6d8de] empty:hidden' });
  const repeatButton = h('button', { type: 'button', class: `min-h-12 rounded-xl bg-accent px-5 font-semibold text-white ${focusClass}`, onclick: () => actions.repeat() }, 'Jugar otra ronda');
  const backButton = h('button', { type: 'button', class: `min-h-12 rounded-xl border border-muted px-5 font-semibold text-white ${focusClass}`, onclick: () => actions.back() }, 'Volver a la sala');
  const waiting = h('p', { class: 'text-sm text-[#d6d8de] empty:hidden' });

  const el = h(
    'section',
    { class: '@container rounded-3xl bg-ink p-4 text-white sm:p-6', 'aria-label': 'Resultado' },
    h(
      'div',
      { class: 'flex flex-col gap-6 @3xl:flex-row @3xl:items-end @3xl:gap-10' },
      h(
        'div',
        { class: 'flex min-w-0 flex-col gap-5 @3xl:flex-[3]' },
        h('div', {}, context, h('h1', { class: 'font-display text-[40px] leading-tight font-bold @3xl:text-5xl' }, 'Podio')),
        steps,
      ),
      h(
        'div',
        { class: 'flex min-w-0 flex-col gap-3.5 @3xl:flex-[2]' },
        restTitle,
        rest,
        note,
        h('div', { class: 'flex flex-col gap-2 @3xl:flex-row @3xl:flex-wrap' }, repeatButton, backButton),
        waiting,
      ),
    ),
  );

  function drawStep({ place, ids }: PodiumStep, model: PodiumModel): HTMLElement {
    const look = LOOKS[place];
    const people = ids.map(model.lookup);
    const faces = people.slice(0, MAX_AVATARS).map((who) => {
      const face = avatar(who, people.length > 1 ? 'size-10 text-base' : look.avatar);
      face.style.boxShadow = `0 0 0 3px ${look.ring}`;
      return face;
    });
    return h(
      'li',
      { class: `flex min-w-0 flex-col items-center gap-1.5 ${look.order}` },
      h('span', { class: 'sr-only' }, `${placeText(place)}: `),
      h('span', { class: 'flex justify-center -space-x-1.5' }, faces),
      h('strong', { class: 'w-full text-center leading-tight font-semibold [overflow-wrap:anywhere] @3xl:text-xl' }, people.map(shownName).join(', ')),
      h('span', { class: 'text-center font-display text-[15px] font-semibold text-[#d6d8de]' }, model.score(ids[0] as string)),
      h('span', { class: `mt-auto flex w-full justify-center rounded-t-2xl rounded-b pt-2.5 font-display text-4xl font-bold text-ink @3xl:text-5xl ${look.block}`, 'aria-hidden': 'true' }, placeText(place)),
    );
  }

  function drawRow(place: number | null, id: string, model: PodiumModel): HTMLElement {
    const who = model.lookup(id);
    const dot = h('span', { class: 'size-2.5 flex-none rounded-full', 'aria-hidden': 'true' });
    dot.style.background = who.color;
    return h(
      'li',
      { class: 'flex min-h-12 items-center gap-3 border-b border-[#3a3d45] last:border-b-0' },
      h('span', { class: 'w-[2.2em] flex-none font-display font-bold text-[#d6d8de]' }, placeText(place)),
      dot,
      h('span', { class: 'min-w-0 flex-1 truncate font-semibold' }, shownName(who)),
      h('span', { class: 'flex-none text-[#d6d8de]' }, model.score(id)),
    );
  }

  function render(model: PodiumModel): void {
    context.textContent = model.context;
    steps.className = `grid max-w-2xl items-end gap-2 @3xl:gap-4 ${COLUMNS[model.podium.steps.length] ?? ''}`;
    steps.replaceChildren(...model.podium.steps.map((step) => drawStep(step, model)));
    const rows = [...model.podium.rest.map((p) => drawRow(p.place, p.id, model)), ...model.unplaced.map((id) => drawRow(null, id, model))];
    rest.replaceChildren(...rows);
    rest.hidden = rows.length === 0;
    restTitle.hidden = rows.length === 0;
    note.textContent = model.note;
    repeatButton.hidden = !model.canRepeat;
    waiting.textContent = model.canRepeat ? '' : `${model.hostName} abre la próxima ronda.`;
  }

  return { el, render };
}
