import { formatMove, isDark, isKing, legalMoves, seatOf, type CheckersMove, type PublicCheckers } from '../../shared/games/checkers';
import { squareName } from '../../shared/games/two-player';
import { h } from '../dom';
import { boardGrid, coordinateMarks } from './board-grid';

export interface CheckersBoardView {
  state: PublicCheckers;
  mySeat: number | null;
  canMove: boolean;
}

export interface CheckersBoard {
  el: HTMLElement;
  render(view: CheckersBoardView): void;
}

const SQUARE_CLASS = 'relative flex aspect-square items-center justify-center disabled:cursor-default';
const PIECE_CLASS = 'pointer-events-none flex size-[76%] items-center justify-center rounded-full shadow-[inset_0_-4px_0_rgba(0,0,0,0.35)]';
const COLOR_NAMES = ['roja', 'negra'] as const;

function startsWith(path: readonly number[], prefix: readonly number[]): boolean {
  return prefix.every((square, i) => path[i] === square);
}

export function checkersBoard(onMove: (move: string) => void): CheckersBoard {
  let view: CheckersBoardView | null = null;
  let prefix: number[] = [];
  let moves: CheckersMove[] = [];

  const grid = boardGrid('Tablero de damas', tap);
  const el = h('div', { class: 'w-full' }, grid.el);

  function myTurn(): boolean {
    return !!view && view.canMove && view.state.outcome === null && view.mySeat === view.state.turn;
  }

  function candidates(): CheckersMove[] {
    return prefix.length === 0 ? [] : moves.filter((m) => startsWith(m.path, prefix));
  }

  // A tap on the final square finishes the move; when two routes end there, each landing is tapped in turn.
  function targetsOf(options: readonly CheckersMove[]): Map<number, CheckersMove | null> {
    const steps = new Set<number>();
    const finishes = new Map<number, CheckersMove>();
    const byEnd = new Map<number, CheckersMove[]>();
    for (const move of options) {
      if (move.path.length === prefix.length) continue;
      const end = move.path.at(-1)!;
      byEnd.set(end, [...(byEnd.get(end) ?? []), move]);
    }
    for (const [end, routes] of byEnd) {
      if (routes.length === 1) finishes.set(end, routes[0]!);
      else for (const route of routes) steps.add(route.path[prefix.length]!);
    }
    const targets = new Map<number, CheckersMove | null>();
    for (const square of steps) targets.set(square, null);
    for (const [square, move] of finishes) if (!steps.has(square)) targets.set(square, move);
    const complete = options.find((move) => move.path.length === prefix.length);
    if (complete && !targets.has(prefix.at(-1)!)) targets.set(prefix.at(-1)!, complete);
    return targets;
  }

  function tap(square: number): void {
    if (!view || !myTurn()) return;
    const targets = targetsOf(candidates());
    const target = targets.get(square);
    if (target) {
      prefix = [];
      onMove(formatMove(target));
      return draw();
    }
    if (target === null) {
      prefix = [...prefix, square];
      return draw();
    }
    const movable = moves.some((m) => m.path[0] === square);
    prefix = movable && prefix[0] !== square ? [square] : [];
    draw();
  }

  function draw(): void {
    if (!view) return;
    const { state } = view;
    const flipped = view.mySeat === 1;
    grid.layout(flipped);
    const targets = targetsOf(candidates());
    const starts = new Set(moves.map((m) => m.path[0]!));
    const interactive = myTurn();

    grid.squares.forEach((button, square) => {
      const piece = state.board[square]!;
      const owner = seatOf(piece);
      const dark = isDark(square);
      const selected = prefix.includes(square);
      const target = targets.has(square);
      button.className = `${SQUARE_CLASS} ${selected ? 'bg-[#f2b632]' : dark ? 'bg-[#3f5f7f]' : 'bg-board'}`;
      button.disabled = !interactive || !(target || starts.has(square));
      const name = squareName(square);
      const label = owner === null ? name : `${name}, ${isKing(piece) ? 'dama' : 'ficha'} ${COLOR_NAMES[owner]}`;
      button.setAttribute('aria-label', target ? `${label}, destino posible` : label);
      button.replaceChildren(...coordinateMarks(square, flipped, dark && !selected));
      if (owner !== null) {
        const disc = h('span', { class: `${PIECE_CLASS} ${owner === 0 ? 'bg-accent' : 'bg-ink'} ring-2 ring-board`, 'aria-hidden': 'true' });
        if (isKing(piece)) disc.innerHTML = '<svg viewBox="0 0 24 24" width="55%" height="55%" aria-hidden="true" fill="#f2b632"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 10H5z"/></svg>';
        button.append(disc);
      }
      if (target) button.append(h('span', { class: 'pointer-events-none absolute size-[30%] rounded-full bg-[#f2b632] ring-[3px] ring-ink', 'aria-hidden': 'true' }));
    });
  }

  function render(next: CheckersBoardView): void {
    const moved = !view || view.state.board !== next.state.board || view.state.turn !== next.state.turn;
    view = next;
    moves = myTurn() ? legalMoves(next.state.board, next.state.turn) : [];
    if (moved || !myTurn()) prefix = [];
    draw();
  }

  return { el, render };
}
