import { pieceCount } from '../../shared/games/checkers';
import type { DuelGameId, DuelOutcome, DuelReason } from '../../shared/games/duels';
import { otherSeat, type Seat } from '../../shared/games/two-player';
import type { PublicDuel, PublicState } from '../../shared/protocol';
import { checkersBoard } from '../boards/checkers-board';
import { chessBoard } from '../boards/chess-board';
import { h } from '../dom';
import { darkClass, nameOf, secondaryClass, type GameView, type ViewContext } from './types';

interface Look {
  title: string;
  sides: readonly [string, string];
  discs: readonly [string, string];
  turn: readonly [string, string];
}

const LOOKS: Record<DuelGameId, Look> = {
  checkers: {
    title: 'Damas',
    sides: ['Rojas', 'Negras'],
    discs: ['bg-accent ring-accent border-board', 'bg-ink ring-ink border-board'],
    turn: ['Turno de las rojas', 'Turno de las negras'],
  },
  chess: {
    title: 'Ajedrez',
    sides: ['Blancas', 'Negras'],
    discs: ['bg-white ring-ink border-white', 'bg-ink ring-ink border-board'],
    turn: ['Juegan las blancas', 'Juegan las negras'],
  },
};

const REASONS: Record<DuelReason, string> = {
  'no-moves': 'el rival no puede mover',
  repetition: 'posición repetida tres veces',
  'kings-only': '25 jugadas de cada lado solo con damas',
  checkmate: 'jaque mate',
  stalemate: 'rey ahogado',
  'fifty-moves': '50 jugadas sin capturas ni peones',
  'insufficient-material': 'sin piezas para dar mate',
  resign: 'rendición',
  agreement: 'acuerdo',
  time: 'tiempo',
};

const FLAG_RETRY_MS = 1000;
const CONFIRM_MS = 4000;

export function sideNames(game: DuelGameId): readonly [string, string] {
  return LOOKS[game].sides;
}

function clockText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

function listNames(names: readonly string[]): string {
  if (names.length < 2) return names.join('');
  const last = names.at(-1) as string;
  return `${names.slice(0, -1).join(', ')} ${/^h?i(?!e)/i.test(last) ? 'e' : 'y'} ${last}`;
}

function minutesText(limitMs: number): string {
  const minutes = Math.round(limitMs / 60_000);
  if (minutes < 1) return `${Math.round(limitMs / 1000)} segundos`;
  return minutes === 1 ? '1 minuto' : `${minutes} minutos`;
}

// Numbers the last moves in pairs: "12. Cf3 Cc6  13. Ab5".
function movesText(duel: PublicDuel): string {
  const start = duel.plies - duel.recent.length;
  return duel.recent
    .map((note, i) => {
      const ply = start + i;
      if (ply % 2 === 0) return `${i === 0 ? '' : '\u2003'}${ply / 2 + 1}. ${note}`;
      return i === 0 ? `${(ply + 1) / 2}… ${note}` : ` ${note}`;
    })
    .join('');
}

export function duelView(game: DuelGameId): (ctx: ViewContext) => GameView {
  const look = LOOKS[game];
  return (ctx) => {
    let state: PublicState | null = null;
    let me = '';
    let flagSentAt = 0;
    let confirming = false;
    let confirmTimer: ReturnType<typeof setTimeout> | undefined;

    const onMove = (move: string): void => {
      const round = state?.duel?.round;
      if (!ctx.send({ t: 'move', move, clientTime: Date.now(), ...(round === undefined ? {} : { round }) })) ctx.toast('Sin conexión. Reintentando…');
    };
    const board = game === 'chess' ? chessBoard(onMove) : checkersBoard(onMove);

    const limitLine = h('p', { class: 'text-sm text-muted' });
    const cards = [playerCard(), playerCard()] as const;
    const topSlot = h('div', { class: '[grid-area:top]' });
    const bottomSlot = h('div', { class: '[grid-area:bottom]' });
    const turnDot = h('span', { 'aria-hidden': 'true' });
    const turnLine = h('strong', { 'aria-live': 'polite' });
    const progressLine = h('span', { class: 'text-muted' });
    const offerLine = h('p', { class: 'rounded-xl bg-[#fbecea] px-4 py-3 font-semibold empty:hidden', role: 'status' });
    const watchersLine = h('p', { class: 'text-sm text-muted empty:hidden' });
    const drawButton = h('button', { type: 'button', class: `${secondaryClass} min-h-12`, onclick: () => ctx.send({ t: 'draw' }) });
    const resignButton = h('button', { type: 'button', class: darkClass, onclick: () => resign() });
    const seatButton = h('button', { type: 'button', class: `${secondaryClass} min-h-12`, onclick: () => ctx.send({ t: state?.seats.includes(me) ? 'stand' : 'sit' }) });
    const againButton = h('button', { type: 'button', class: darkClass, onclick: () => ctx.send({ t: 'reset' }) }, 'Nueva partida');

    const el = h(
      'div',
      { class: "grid max-w-[35rem] gap-3 [grid-template-areas:'title'_'top'_'board'_'bottom'_'side'] xl:max-w-none xl:grid-cols-[minmax(0,35rem)_minmax(16rem,1fr)] xl:grid-rows-[auto_auto_auto_1fr] xl:gap-x-8 xl:gap-y-3.5 xl:[grid-template-areas:'board_title'_'board_top'_'board_bottom'_'board_side']" },
      h('div', { class: '[grid-area:title]' }, h('h1', { class: 'font-display text-3xl font-bold xl:text-[44px] xl:leading-tight' }, look.title), limitLine),
      topSlot,
      h(
        'div',
        { class: 'flex min-w-0 flex-col gap-3 [grid-area:board]' },
        board.el,
        h(
          'div',
          { class: `flex gap-x-3 gap-y-1 text-[15px] ${game === 'chess' ? 'flex-col' : 'flex-wrap items-center justify-between'}` },
          h('span', { class: 'flex items-center gap-2' }, turnDot, turnLine),
          progressLine,
        ),
      ),
      bottomSlot,
      h(
        'div',
        { class: 'flex flex-col gap-3 [grid-area:side]' },
        offerLine,
        h('div', { class: 'grid grid-cols-2 gap-2 xl:flex xl:flex-wrap' }, drawButton, resignButton, againButton, seatButton),
        watchersLine,
      ),
    );

    function resign(): void {
      if (!confirming) {
        confirming = true;
        confirmTimer = setTimeout(cancelResign, CONFIRM_MS);
        return drawResign();
      }
      cancelResign();
      ctx.send({ t: 'quit' });
    }

    function cancelResign(): void {
      clearTimeout(confirmTimer);
      confirming = false;
      drawResign();
    }

    function drawResign(): void {
      resignButton.textContent = confirming ? '¿Rendirte? Toca otra vez' : 'Rendirse';
    }

    function leftMs(duel: PublicDuel, seat: Seat): number {
      const running = duel.clock.running && duel.board.state.turn === seat;
      return Math.max(0, duel.clock.leftMs[seat] - (running ? ctx.serverNow() - (state?.now ?? 0) : 0));
    }

    function outcomeText(outcome: DuelOutcome, players: PublicDuel['players']): string {
      if (outcome.kind === 'draw') return `Tablas · ${REASONS[outcome.reason]}`;
      const winner = players[outcome.seat];
      return `${winner === me ? '¡Ganaste!' : `Ganó ${nameOf(state as PublicState, winner)}`} · ${REASONS[outcome.reason]}`;
    }

    function absent(duel: PublicDuel): string | undefined {
      return state?.players.find((p) => !p.online && duel.players.includes(p.id))?.id;
    }

    function drawStatus(duel: PublicDuel): void {
      const { turn } = duel.board.state;
      const winner = duel.outcome?.kind === 'win' ? duel.outcome.seat : null;
      turnDot.className = `size-3.5 flex-none rounded-full ring-2 ring-inset ${look.discs[winner ?? turn]} ${duel.outcome?.kind === 'draw' ? 'hidden' : ''}`;
      if (duel.outcome) turnLine.textContent = outcomeText(duel.outcome, duel.players);
      else if (duel.players.includes(null)) turnLine.textContent = 'Faltan jugadores en la mesa';
      else if (duel.plies === 0 && absent(duel)) turnLine.textContent = `Esperando a que vuelva ${nameOf(state as PublicState, absent(duel))}`;
      else turnLine.textContent = duel.plies === 0 ? `${look.turn[turn]} · el reloj parte con la primera jugada` : look.turn[turn];
      progressLine.textContent =
        duel.board.game === 'checkers'
          ? `Rojas ${pieceCount(duel.board.state.board, 0)} · Negras ${pieceCount(duel.board.state.board, 1)}`
          : movesText(duel);
    }

    function drawCard(duel: PublicDuel, seat: Seat): void {
      const card = cards[seat];
      const player = duel.players[seat];
      const mine = player === me;
      const ready = !duel.outcome && !duel.players.includes(null);
      const toMove = ready && duel.board.state.turn === seat;
      const online = (state as PublicState).players.find((p) => p.id === player)?.online ?? false;
      let status = '';
      if (duel.outcome?.kind === 'win') status = duel.outcome.seat === seat ? (mine ? 'ganaste' : 'ganó') : mine ? 'perdiste' : 'perdió';
      else if (duel.outcome) status = 'tablas';
      else if (ready) status = toMove ? (mine ? 'te toca' : 'le toca') : mine ? 'esperas' : 'espera';
      card.el.className = `flex items-center gap-2.5 rounded-[14px] px-3 py-2 xl:gap-3 xl:rounded-2xl xl:px-4 xl:py-3.5 ${toMove ? 'bg-[#fbecea] shadow-[inset_0_0_0_2px_#c8352a]' : 'bg-paper'}`;
      card.name.textContent = player === null ? 'Asiento libre' : `${nameOf(state as PublicState, player)}${mine ? ' (tú)' : ''}`;
      card.detail.textContent = [look.sides[seat], status, player !== null && !online ? 'desconectado' : ''].filter(Boolean).join(' · ');
      card.clock.className = `font-display text-[26px] font-bold tabular-nums 2xl:text-4xl ${toMove ? 'text-accent' : 'text-muted'}`;
      card.clock.textContent = clockText(leftMs(duel, seat));
    }

    function drawActions(duel: PublicDuel, mySeat: Seat | null): void {
      const current = state as PublicState;
      const { running } = duel.clock;
      const playing = running && mySeat !== null;
      const seated = current.seats.includes(me);
      const online = new Set(current.players.filter((p) => p.online).map((p) => p.id));
      const offered = playing && duel.drawOffer === otherSeat(mySeat);
      const waiting = playing && duel.drawOffer === mySeat;
      offerLine.textContent = offered ? `${nameOf(current, duel.players[otherSeat(mySeat)])} ofrece tablas. Acéptalas o sigue jugando.` : '';
      drawButton.hidden = !playing;
      drawButton.disabled = waiting;
      drawButton.textContent = offered ? 'Aceptar tablas' : waiting ? 'Tablas ofrecidas' : 'Ofrecer tablas';
      resignButton.hidden = !playing;
      if (!playing && confirming) cancelResign();
      const managed = current.competition !== null;
      againButton.hidden = managed || !duel.outcome || !seated;
      seatButton.hidden = managed || running || (!seated && current.seats.every((id) => id !== null && online.has(id)));
      seatButton.textContent = seated ? 'Dejar el asiento' : 'Sentarme a jugar';
      const watchers = current.players.filter((p) => p.online && !duel.players.includes(p.id)).map((p) => p.name);
      watchersLine.textContent = !managed && watchers.length > 0 ? `Mirando la partida: ${listNames(watchers)}.` : '';
    }

    function render(next: PublicState, myId: string): void {
      state = next;
      me = myId;
      const { duel } = next;
      if (!duel || duel.board.game !== game) return;
      const index = duel.players.indexOf(me);
      const mySeat: Seat | null = index === 0 || index === 1 ? index : null;
      const bottom: Seat = mySeat ?? 0;
      limitLine.textContent = `Partida de a dos · ${minutesText(duel.clock.limitMs)} por jugador`;
      const canMove = duel.outcome === null && !duel.players.includes(null) && (duel.plies > 0 || !absent(duel));
      // Each board only accepts its own game's state, checked above.
      (board.render as (view: { state: PublicDuel['board']['state']; mySeat: Seat | null; canMove: boolean }) => void)({ state: duel.board.state, mySeat, canMove });
      if (cards[bottom].el.parentElement !== bottomSlot) {
        topSlot.replaceChildren(cards[otherSeat(bottom)].el);
        bottomSlot.replaceChildren(cards[bottom].el);
      }
      drawCard(duel, 0);
      drawCard(duel, 1);
      drawStatus(duel);
      drawActions(duel, mySeat);
    }

    function tick(): void {
      const duel = state?.duel;
      if (!duel?.clock.running) return;
      const { turn } = duel.board.state;
      const left = leftMs(duel, turn);
      cards[turn].clock.textContent = clockText(left);
      // The room rules on the flag with its own clock; this only asks it to look.
      if (left === 0 && Date.now() - flagSentAt >= FLAG_RETRY_MS) {
        flagSentAt = Date.now();
        ctx.send({ t: 'flag' });
      }
    }

    function playerCard() {
      const seat = (): HTMLElement => h('span', { class: 'block truncate text-[13px] text-muted xl:text-sm' });
      const name = h('strong', { class: 'block truncate' });
      const detail = seat();
      const clock = h('span', { role: 'timer' });
      const disc = h('span', { 'aria-hidden': 'true' });
      return { el: h('div', {}, disc, h('span', { class: 'min-w-0 flex-1' }, name, detail), clock), name, detail, clock, disc };
    }

    cards.forEach((card, seat) => {
      card.disc.className = `size-8 flex-none rounded-full border-2 ring-2 xl:size-9 ${look.discs[seat]}`;
    });
    drawResign();
    return { el, render, tick };
  };
}
