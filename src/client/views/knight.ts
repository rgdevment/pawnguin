import { knightTargets, squareName } from '../../shared/games/knight-tour';
import type { TrialBoard } from '../../shared/games/trials';
import { h } from '../dom';
import type { GameView, ViewContext } from './types';
import { formatTime, trialView, type TrialBoardView } from './trial';

const KNIGHT_SVG =
  '<svg width="78%" height="78%" viewBox="0 0 40 40" aria-hidden="true"><path d="M11 34h19v-3H11z M13 31c0-6 4-9 6-13-3 1-5 0-6-2l7-8c3-1 7 0 9 4 2 5 2 11 0 19z" fill="#fff" stroke="#1c1d21" stroke-width="1.5" stroke-linejoin="round"/><circle cx="23" cy="12" r="1.6" fill="#1c1d21"/></svg>';

export function knightBoard(ctx: ViewContext): TrialBoardView {
  const grid = h('div', { class: 'grid overflow-hidden rounded-xl shadow-[0_0_0_2px_#1c1d21]', role: 'group', 'aria-label': 'Tablero del caballo' });
  const count = h('p', { class: 'text-[15px]' });
  const el = h('div', { class: '@container flex w-full max-w-[560px] flex-col gap-3' }, grid, count);
  let size = 0;
  let cells: HTMLButtonElement[] = [];

  function build(n: number): void {
    size = n;
    grid.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
    cells = Array.from({ length: n * n }, () => h('button', { type: 'button', class: 'flex aspect-square items-center justify-center border-0 p-0 font-display font-semibold' }));
    // The top row is the highest rank, as on a chessboard seen from the first player's side.
    const order = Array.from({ length: n * n }, (_, i) => (n - 1 - Math.floor(i / n)) * n + (i % n));
    grid.replaceChildren(...order.map((index) => {
      const cell = cells[index] as HTMLButtonElement;
      cell.style.fontSize = `calc(100cqw / ${n} * 0.36)`;
      cell.addEventListener('click', () => ctx.send({ t: 'move', move: { to: squareName(index, size) }, clientTime: Date.now() }) || ctx.toast('Sin conexión. Reintentando…'));
      return cell;
    }));
  }

  function render(board: TrialBoard, playing: boolean): void {
    if (board.game !== 'knight-tour') return;
    if (board.size !== size) build(board.size);
    const visited = new Map(board.path.map((square, i) => [square, i + 1]));
    const last = board.path.at(-1) as number;
    const targets = new Set(playing ? knightTargets(last, size, new Set(board.path)) : []);
    cells.forEach((cell, index) => {
      const dark = ((index % size) + Math.floor(index / size)) % 2 === 0;
      const step = visited.get(index);
      const isKnight = index === last;
      const target = targets.has(index);
      cell.style.background = isKnight ? '#c8352a' : step ? (dark ? '#243a50' : '#cbbf9f') : dark ? '#3f5f7f' : '#e8e1d0';
      cell.style.color = dark ? '#ffffff' : '#1c1d21';
      cell.disabled = !target;
      cell.classList.toggle('cursor-pointer', target);
      if (isKnight) cell.innerHTML = KNIGHT_SVG;
      else if (target) cell.replaceChildren(h('span', { class: 'size-[34%] rounded-full bg-accent shadow-[0_0_0_3px_#fff]' }));
      else cell.textContent = step ? String(step) : '';
      const name = squareName(index, size);
      cell.setAttribute('aria-label', `${name}${isKnight ? ', caballo' : step === 1 ? ', salida' : step ? `, salto ${step - 1}` : ''}${target ? ', salto posible' : ''}`);
    });
    count.replaceChildren(h('strong', { class: 'font-display text-xl' }, String(board.path.length)), ` de ${size * size} casillas`);
  }

  return { el, render };
}

export function knightView(ctx: ViewContext): GameView {
  return trialView(ctx, {
    title: 'Salto del caballo',
    listTitle: 'Todos en vivo',
    subtitle: (trial) => `Ronda ${trial.round} · recorre las ${trial.size * trial.size} casillas sin repetir`,
    startHint: (trial) =>
      `Tablero de ${trial.size}×${trial.size}. Tu reloj corre desde que tocas Empezar, y ahí ves la casilla de salida. Toca un punto rojo para saltar; los números marcan el orden de tus saltos.`,
    board: knightBoard,
    progress: (a) => (a.status === 'stuck' ? `Sin salidas en ${a.done}` : a.status === 'quit' ? `Se rindió en ${a.done}` : `${a.done} de ${a.total}`),
    ending: (a) =>
      a.status === 'won'
        ? `¡Recorriste las ${a.total} casillas en ${formatTime(a.timeMs ?? 0)}!`
        : a.status === 'stuck'
          ? `Sin salidas: llegaste a ${a.done} de ${a.total} casillas.`
          : `Te rendiste en ${a.done} de ${a.total} casillas.`,
  });
}
