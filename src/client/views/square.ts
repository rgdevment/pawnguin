import { lines, magicSum } from '../../shared/games/magic-square';
import type { TrialBoard } from '../../shared/games/trials';
import { h } from '../dom';
import type { GameView, ViewContext } from './types';
import { formatTime, trialView, type TrialBoardView } from './trial';

function lineNames(size: number): string[] {
  const rows = Array.from({ length: size }, (_, i) => `Fila ${i + 1}`);
  const cols = Array.from({ length: size }, (_, i) => `Col. ${i + 1}`);
  return [...rows, ...cols, 'Diag. ↘', 'Diag. ↙'];
}

export function squareBoard(ctx: ViewContext): TrialBoardView {
  const grid = h('div', { class: 'grid gap-2', role: 'group', 'aria-label': 'Cuadrado' });
  const sums = h('div', { class: 'flex flex-wrap gap-1.5' });
  const pad = h('div', { class: 'grid grid-cols-5 gap-1.5', role: 'group', 'aria-label': 'Números' });
  const status = h('p', { class: 'text-[15px] font-semibold text-muted' });
  const el = h('div', { class: '@container flex w-full max-w-[420px] flex-col gap-3' }, grid, sums, pad, status);
  let size = 0;
  let selected = -1;
  let current: Extract<TrialBoard, { game: 'magic-square' }> | null = null;
  let active = false;
  let cells: HTMLButtonElement[] = [];
  let keys: HTMLButtonElement[] = [];

  function put(value: number | null): void {
    if (selected < 0) return ctx.toast('Elige primero una casilla.');
    ctx.send({ t: 'move', move: { cell: selected, value }, clientTime: Date.now() }) || ctx.toast('Sin conexión. Reintentando…');
  }

  function build(n: number): void {
    size = n;
    selected = -1;
    grid.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
    cells = Array.from({ length: n * n }, (_, i) => {
      const cell = h('button', { type: 'button', class: 'aspect-square rounded-2xl border-0 font-display font-bold' });
      cell.style.fontSize = `calc(100cqw / ${n} * 0.42)`;
      cell.addEventListener('click', () => {
        selected = i;
        paint();
      });
      return cell;
    });
    grid.replaceChildren(...cells);
    keys = Array.from({ length: n * n }, (_, i) => {
      const key = h('button', { type: 'button', class: 'min-h-11 rounded-xl border border-field bg-white font-display text-lg font-semibold', 'aria-label': `Poner ${i + 1}` }, String(i + 1));
      key.addEventListener('click', () => put(i + 1));
      return key;
    });
    const clear = h('button', { type: 'button', class: 'min-h-11 rounded-xl bg-ink text-sm font-semibold text-white', 'aria-label': 'Borrar casilla' }, 'Borrar');
    clear.addEventListener('click', () => put(null));
    pad.replaceChildren(...keys, clear);
  }

  function paint(): void {
    if (!current) return;
    const board = current;
    const used = new Set(board.cells.filter((v): v is number => v !== null));
    cells.forEach((cell, i) => {
      const value = board.cells[i] ?? null;
      const fixed = board.fixed.includes(i);
      const isSelected = i === selected && !fixed && active;
      cell.textContent = value === null ? '' : String(value);
      cell.disabled = fixed || !active;
      cell.setAttribute('aria-pressed', String(isSelected));
      cell.setAttribute('aria-label', `Casilla ${i + 1}${fixed ? ', fija' : ''}${value === null ? ', vacía' : `, ${value}`}`);
      cell.style.background = isSelected ? '#c8352a' : fixed ? '#1c1d21' : value === null ? '#f6f4ef' : '#f3d5cf';
      cell.style.color = isSelected || fixed ? '#ffffff' : '#1c1d21';
      cell.style.boxShadow = isSelected || fixed ? 'none' : 'inset 0 0 0 2px #e2ddd2';
    });
    keys.forEach((key, i) => {
      key.disabled = !active;
      key.style.color = used.has(i + 1) ? '#767b85' : '#1c1d21';
    });
    const target = magicSum(size);
    const names = lineNames(size);
    sums.replaceChildren(
      ...lines(board.cells, size).map((line, i) => {
        const good = line.full && line.sum === target;
        const bad = line.full && line.sum !== target;
        const chip = h('span', { class: 'rounded-full px-2 py-0.5 text-[13px] font-semibold' }, `${names[i]}${line.full ? ` = ${line.sum}` : ' …'}`);
        chip.style.background = good ? '#dcebe3' : bad ? '#f6d9d5' : '#efece5';
        chip.style.color = good ? '#1f5a40' : bad ? '#9b2a20' : '#5a5f6b';
        return chip;
      }),
    );
    status.textContent = active ? `Suma ${target} en cada fila, columna y diagonal, usando del 1 al ${size * size} una vez.` : '';
  }

  function render(board: TrialBoard, playing: boolean): void {
    if (board.game !== 'magic-square') return;
    if (board.size !== size) build(board.size);
    if (current && current.fixed.join() !== board.fixed.join()) selected = -1;
    current = board;
    active = playing;
    paint();
  }

  return { el, render };
}

export function squareView(ctx: ViewContext): GameView {
  return trialView(ctx, {
    title: 'Cuadrado mágico',
    listTitle: 'Tiempos de la sala',
    subtitle: (trial) => `Ronda ${trial.round} · cada uno en su tablero · ${trial.size}×${trial.size}`,
    startHint: (trial) =>
      `Pon los números del 1 al ${trial.size * trial.size} para que cada fila, columna y diagonal sume ${magicSum(trial.size)}. Tu reloj corre desde que tocas Empezar. Las casillas oscuras vienen dadas.`,
    board: squareBoard,
    progress: (a) => (a.status === 'won' ? 'terminó' : a.status === 'quit' ? 'se rindió' : 'jugando'),
    ending: (a) => (a.status === 'won' ? `¡Resuelto en ${formatTime(a.timeMs ?? 0)}! Tu tiempo queda guardado.` : 'Te rendiste en esta ronda.'),
  });
}
