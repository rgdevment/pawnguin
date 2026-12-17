import { BOARD_LABELS, RANKED_BOARDS, boardGame, type BoardKey, type Mark, type RankedGame } from '../shared/boards';
import { h } from './dom';

export const fieldClass =
  'min-h-12 w-full rounded-xl border border-field bg-white px-3.5 text-base text-ink placeholder:text-muted/70';
export const primaryClass =
  'flex min-h-12 w-full items-center justify-center rounded-xl bg-accent px-4 font-semibold text-white disabled:opacity-60';
export const secondaryClass =
  'flex min-h-12 w-full items-center justify-center rounded-xl border border-field bg-white px-4 font-semibold text-ink disabled:opacity-60';
export const darkClass =
  'flex min-h-12 w-full items-center justify-center rounded-xl bg-ink px-4 font-semibold text-white disabled:opacity-60';

export const GAME_LABELS: Record<RankedGame, string> = { 'knight-tour': 'Salto del caballo', 'magic-square': 'Cuadrado mágico' };
const SHORT_GAME_LABELS: Record<RankedGame, string> = { 'knight-tour': 'Caballo', 'magic-square': 'Cuadrado' };

export function boardSize(board: BoardKey): string {
  const n = board.slice(board.lastIndexOf('-') + 1);
  return `${n}×${n}`;
}

export function shortBoardLabel(board: BoardKey): string {
  return `${SHORT_GAME_LABELS[boardGame(board)]} ${boardSize(board)}`;
}

export function boardsOf(game: RankedGame): BoardKey[] {
  return RANKED_BOARDS.filter((board) => boardGame(board) === game);
}

export { BOARD_LABELS };

export function formatTime(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

export function formatMark(mark: Mark): string {
  if (mark.won) return formatTime(mark.timeMs);
  return `${mark.score} casillas · ${formatTime(mark.timeMs)}`;
}

export function ordinal(rank: number): string {
  return `${rank}.º`;
}

const MEDALS = ['bg-[#f2b632]', 'bg-[#c3cad3]', 'bg-[#d08a5a]'];

export function rankBadge(rank: number): HTMLElement {
  return h(
    'span',
    { class: `flex size-8 shrink-0 items-center justify-center rounded-[10px] font-display text-sm font-bold text-ink ${MEDALS[rank - 1] ?? 'bg-sand'}` },
    ordinal(rank),
  );
}

export function segmented<T extends string>(options: { value: T; label: string }[], current: T, pick: (value: T) => void): HTMLElement {
  return h(
    'div',
    { class: 'grid grid-cols-2 gap-1 rounded-[14px] bg-sand p-1' },
    options.map(({ value, label }) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(value === current),
          class: `min-h-11 rounded-[11px] font-semibold ${value === current ? 'bg-white text-ink shadow-sm' : 'text-muted'}`,
          onclick: () => pick(value),
        },
        label,
      ),
    ),
  );
}

export function pills<T extends string>(options: { value: T; label: string }[], current: T, pick: (value: T) => void): HTMLElement {
  return h(
    'div',
    { class: 'flex flex-wrap gap-2' },
    options.map(({ value, label }) =>
      h(
        'button',
        {
          type: 'button',
          'aria-pressed': String(value === current),
          class: `min-h-11 min-w-16 rounded-full border px-3.5 font-semibold ${value === current ? 'border-ink bg-ink text-white' : 'border-field bg-white text-ink'}`,
          onclick: () => pick(value),
        },
        label,
      ),
    ),
  );
}

export function backLink(href: string, label: string): HTMLElement {
  const link = h('a', { href, class: 'flex min-h-11 items-center gap-1.5 self-start font-semibold' }, label);
  link.insertAdjacentHTML(
    'afterbegin',
    '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 6l-6 6 6 6"></path></svg>',
  );
  return link;
}
