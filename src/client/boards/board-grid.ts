import { squareName } from '../../shared/games/two-player';
import { h } from '../dom';

export interface BoardGrid {
  el: HTMLElement;
  squares: HTMLButtonElement[];
  layout(flipped: boolean): void;
}

export function boardGrid(label: string, onTap: (square: number) => void): BoardGrid {
  const squares = Array.from({ length: 64 }, (_, square) =>
    h('button', { type: 'button', 'data-square': squareName(square), onclick: () => onTap(square) }),
  );
  const grid = h('div', { class: 'grid aspect-square w-full grid-cols-8 overflow-hidden rounded-xl ring-2 ring-ink', role: 'group', 'aria-label': label });
  let current: boolean | null = null;

  function orderFor(flipped: boolean): number[] {
    const order: number[] = [];
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 8; col++) order.push(flipped ? row * 8 + (7 - col) : (7 - row) * 8 + col);
    }
    return order;
  }

  function layout(flipped: boolean): void {
    if (current === flipped) return;
    current = flipped;
    grid.replaceChildren(...orderFor(flipped).map((square) => squares[square]!));
  }

  return { el: grid, squares, layout };
}

export function coordinateMarks(square: number, flipped: boolean, dark: boolean): Node[] {
  const file = square % 8;
  const rank = Math.floor(square / 8);
  const tone = dark ? 'text-white/80' : 'text-ink/60';
  const marks: Node[] = [];
  if (file === (flipped ? 7 : 0)) {
    marks.push(h('span', { class: `pointer-events-none absolute top-0.5 left-1 text-[10px] font-semibold sm:text-xs ${tone}`, 'aria-hidden': 'true' }, String(rank + 1)));
  }
  if (rank === (flipped ? 7 : 0)) {
    marks.push(h('span', { class: `pointer-events-none absolute right-1 bottom-0 text-[10px] font-semibold sm:text-xs ${tone}`, 'aria-hidden': 'true' }, 'abcdefgh'[file]!));
  }
  return marks;
}
