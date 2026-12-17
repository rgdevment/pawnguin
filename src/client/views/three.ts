import type { Mark, PublicState } from '../../shared/protocol';
import { h } from '../dom';
import { nameOf, secondaryClass, type GameView, type ViewContext } from './types';

const MARKS = ['X', 'O'] as const;
const MARK_COLORS = ['text-accent', 'text-blue'] as const;
const CELL_CLASS =
  'flex aspect-square items-center justify-center rounded-2xl font-display text-5xl font-bold shadow-sm disabled:cursor-default sm:text-6xl';

export function threeView(ctx: ViewContext): GameView {
  let state: PublicState | null = null;
  let me = '';
  const turnLine = h('p', { class: 'min-h-7 text-lg font-semibold', 'aria-live': 'polite' });
  const cells = Array.from({ length: 9 }, (_, i) =>
    h('button', {
      type: 'button',
      class: `${CELL_CLASS} bg-white`,
      'aria-label': `Casilla ${i + 1}`,
      onclick: () => ctx.send({ t: 'move', move: { cell: i }, clientTime: Date.now() }) || ctx.toast('Sin conexión. Reintentando…'),
    }),
  );
  const seatButton = h('button', { type: 'button', class: secondaryClass });
  seatButton.addEventListener('click', () => ctx.send({ t: state?.seats.includes(me) ? 'stand' : 'sit' }));
  const resetButton = h('button', { type: 'button', class: secondaryClass }, 'Nueva partida');
  resetButton.addEventListener('click', () => ctx.send({ t: 'reset' }));
  const metaLine = h('p', { class: 'text-sm text-muted' });

  const el = h(
    'div',
    { class: 'flex flex-col gap-4' },
    h('h1', { class: 'font-display text-3xl font-bold sm:text-4xl' }, 'Tres en línea'),
    h('p', { class: 'text-muted' }, 'Tablero de prueba de a dos: dos se sientan y el resto mira. La sala valida cada jugada.'),
    turnLine,
    h('div', { class: 'grid w-full max-w-sm grid-cols-3 gap-2 rounded-3xl bg-board p-2 sm:max-w-md', role: 'group', 'aria-label': 'Tablero' }, cells),
    h('div', { class: 'flex flex-wrap gap-2' }, seatButton, resetButton),
    metaLine,
  );

  function render(next: PublicState, myId: string): void {
    state = next;
    me = myId;
    const { seats, board, players } = next;
    if (!board) return;
    const mySeat = seats.indexOf(me);
    const online = new Set(players.filter((p) => p.online).map((p) => p.id));

    board.cells.forEach((mark: Mark | null, i) => {
      const cell = cells[i];
      if (!cell) return;
      const winning = board.outcome?.kind === 'win' && board.outcome.line.includes(i);
      cell.textContent = mark === null ? '' : MARKS[mark];
      cell.className = `${CELL_CLASS} ${winning ? 'bg-accent-soft' : 'bg-white'} ${mark === null ? '' : MARK_COLORS[mark]}`;
      cell.disabled = mark !== null || board.outcome !== null || mySeat !== board.turn || seats.includes(null);
      cell.setAttribute('aria-label', `Casilla ${i + 1}${mark === null ? ', libre' : `, ${MARKS[mark]}`}`);
    });

    if (board.outcome?.kind === 'win') {
      const winner = seats[board.outcome.seat];
      turnLine.textContent = winner === me ? '¡Ganaste!' : `Ganó ${nameOf(next, winner)} con ${MARKS[board.outcome.seat]}`;
    } else if (board.outcome?.kind === 'draw') {
      turnLine.textContent = 'Empate';
    } else if (seats.some((s) => s === null)) {
      turnLine.textContent = 'Esperando jugadores para los dos asientos';
    } else {
      const current = seats[board.turn];
      turnLine.textContent = current === me ? `Tu turno (${MARKS[board.turn]})` : `Turno de ${nameOf(next, current)} (${MARKS[board.turn]})`;
    }

    seatButton.textContent = mySeat >= 0 ? 'Dejar el asiento' : 'Sentarme a jugar';
    seatButton.disabled = mySeat < 0 && seats.every((owner) => owner !== null && online.has(owner));
    resetButton.disabled = mySeat < 0 || (board.moves > 0 && board.outcome === null);
    metaLine.textContent =
      board.lastMoveAt === null
        ? `Partida ${board.round}`
        : `Partida ${board.round} · ${board.moves} jugadas · última a las ${new Date(board.lastMoveAt).toLocaleTimeString()} (hora de la sala)`;
  }

  return { el, render };
}
