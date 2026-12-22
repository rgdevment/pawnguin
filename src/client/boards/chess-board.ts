import { colorOf, formatMove, legalMoves, type ChessMove, type Promotion, type PublicChess } from '../../shared/games/chess';
import { squareName } from '../../shared/games/two-player';
import { h } from '../dom';
import { boardGrid, coordinateMarks } from './board-grid';
import { PIECE_NAMES, pieceSvg } from './pieces';

export interface ChessBoardView {
  state: PublicChess;
  mySeat: number | null;
  canMove: boolean;
}

export interface ChessBoard {
  el: HTMLElement;
  render(view: ChessBoardView): void;
}

const PROMOTION_CHOICES: readonly Promotion[] = ['q', 'r', 'b', 'n'];
const SQUARE_CLASS = 'relative flex aspect-square items-center justify-center disabled:cursor-default';

function squareTone(square: number, highlight: 'selected' | 'last' | 'check' | null): string {
  const dark = ((square % 8) + Math.floor(square / 8)) % 2 === 0;
  if (highlight === 'selected') return 'bg-[#f2b632]';
  if (highlight === 'check') return 'bg-[#e0796f]';
  if (highlight === 'last') return dark ? 'bg-[#9a8f4c]' : 'bg-[#efe3a1]';
  return dark ? 'bg-[#7a95b0]' : 'bg-board';
}

export function chessBoard(onMove: (move: string) => void): ChessBoard {
  let view: ChessBoardView | null = null;
  let selected: number | null = null;
  let pendingPromotion: ChessMove[] | null = null;
  let moves: ChessMove[] = [];

  const grid = boardGrid('Tablero de ajedrez', tap);
  const picker = h('div', { class: 'absolute inset-0 hidden items-center justify-center rounded-xl bg-ink/45 p-4' });
  const el = h('div', { class: 'relative w-full' }, grid.el, picker);

  function myTurn(): boolean {
    return !!view && view.canMove && view.state.outcome === null && view.mySeat === view.state.turn;
  }

  function tap(square: number): void {
    if (!view || !myTurn()) return;
    const piece = view.state.board[square]!;
    if (selected !== null) {
      const options = moves.filter((m) => m.from === selected && m.to === square);
      if (options.length === 1) return send(options[0]!);
      if (options.length > 1) {
        pendingPromotion = options;
        return draw();
      }
    }
    selected = colorOf(piece) === view.state.turn && selected !== square ? square : null;
    draw();
  }

  function send(move: ChessMove): void {
    selected = null;
    pendingPromotion = null;
    onMove(formatMove(move));
    draw();
  }

  function drawPicker(): void {
    if (!pendingPromotion || !view) {
      picker.classList.replace('flex', 'hidden');
      picker.replaceChildren();
      return;
    }
    if (picker.classList.contains('flex')) return;
    const options = pendingPromotion;
    const seatPiece = (kind: string): string => (view?.state.turn === 0 ? kind.toUpperCase() : kind);
    const buttons = PROMOTION_CHOICES.map((choice) => {
      const button = h('button', {
        type: 'button',
        class: 'flex size-16 items-center justify-center rounded-xl bg-board sm:size-20',
        'aria-label': `Coronar con ${PIECE_NAMES[choice]}`,
        onclick: () => {
          const move = options.find((m) => m.promotion === choice);
          if (move) send(move);
        },
      });
      button.innerHTML = pieceSvg(seatPiece(choice));
      return button;
    });
    const cancel = h('button', { type: 'button', class: 'min-h-11 rounded-xl border border-line px-4 font-semibold', onclick: () => {
      pendingPromotion = null;
      draw();
    } }, 'Cancelar');
    picker.replaceChildren(
      h('div', { class: 'flex flex-col items-center gap-3 rounded-2xl bg-white p-4 shadow-lg', role: 'dialog', 'aria-label': 'Elige la pieza para coronar' },
        h('p', { class: 'font-display text-lg font-semibold' }, 'Corona tu peón'),
        h('div', { class: 'flex gap-2' }, buttons),
        cancel,
      ),
    );
    picker.classList.replace('hidden', 'flex');
    buttons[0]?.focus();
  }

  function draw(): void {
    if (!view) return;
    const { state } = view;
    const flipped = view.mySeat === 1;
    grid.layout(flipped);
    const targets = new Set(selected === null ? [] : moves.filter((m) => m.from === selected).map((m) => m.to));
    const last = state.last ? [state.last.slice(0, 2), state.last.slice(2, 4)] : [];
    const checkedKing = state.check ? state.board.indexOf(state.turn === 0 ? 'K' : 'k') : -1;
    const interactive = myTurn();

    grid.squares.forEach((button, square) => {
      const piece = state.board[square]!;
      const name = squareName(square);
      const highlight = square === selected ? 'selected' : square === checkedKing ? 'check' : last.includes(name) ? 'last' : null;
      const dark = ((square % 8) + Math.floor(square / 8)) % 2 === 0;
      button.className = `${SQUARE_CLASS} ${squareTone(square, highlight)}`;
      const target = targets.has(square);
      const mine = colorOf(piece) === state.turn;
      button.disabled = !interactive || (!target && !mine);
      const label = piece === '.' ? name : `${name}, ${PIECE_NAMES[piece.toLowerCase()]} ${colorOf(piece) === 0 ? 'blanco' : 'negro'}`;
      button.setAttribute('aria-label', target ? `${label}, destino posible` : label);
      button.replaceChildren(...coordinateMarks(square, flipped, dark && highlight === null));
      if (piece !== '.') button.insertAdjacentHTML('beforeend', pieceSvg(piece));
      if (target) {
        button.append(
          piece === '.'
            ? h('span', { class: 'pointer-events-none size-[28%] rounded-full bg-ink/35', 'aria-hidden': 'true' })
            : h('span', { class: 'pointer-events-none absolute inset-0.5 rounded-full ring-4 ring-ink/35', 'aria-hidden': 'true' }),
        );
      }
    });
    drawPicker();
  }

  function render(next: ChessBoardView): void {
    const moved = !view || view.state.board !== next.state.board || view.state.turn !== next.state.turn;
    view = next;
    moves = myTurn() ? legalMoves(next.state) : [];
    if (moved || !myTurn()) {
      selected = null;
      pendingPromotion = null;
    }
    draw();
  }

  return { el, render };
}
