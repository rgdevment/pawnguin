import { KNIGHT_TOUR_ID, squareName } from '../../shared/games/knight-tour';
import { magicSum } from '../../shared/games/magic-square';
import type { TrialGameId } from '../../shared/games/trials';
import { markFrom, sizedBoard, type BoardKey } from '../../shared/boards';
import type { PublicAttempt, PublicState, PublicTrial } from '../../shared/protocol';
import { h } from '../dom';
import { localMarks, restoreLocalMark, saveLocalMark, type LocalMark } from '../local-marks';
import { ranked } from '../ranked';
import { rankedStatusBox, type TicketError } from '../ranked-attempt';
import { knightBoard } from './knight';
import { squareBoard } from './square';
import { formatTime, type TrialBoardView } from './trial';
import { secondaryClass, type GameView, type ViewContext } from './types';

interface Choice {
  game: TrialGameId;
  size: number;
  ranked: boolean;
}

const GAMES: { id: TrialGameId; name: string; sizes: number[]; dark: string; light: string }[] = [
  { id: 'knight-tour', name: 'Salto del caballo', sizes: [5, 6, 8], dark: '#3f5f7f', light: '#e8e1d0' },
  { id: 'magic-square', name: 'Cuadrado mágico', sizes: [3, 4], dark: '#c8352a', light: '#f3d5cf' },
];

const TICKET_ERRORS: Partial<Record<TicketError, string>> = {
  'no-account': 'Entra a tu cuenta para jugar por el ranking.',
  'not-configured': 'El ranking aún no está disponible en este sitio.',
  failed: 'No pudimos preparar tu intento con ranking.',
};

const nameOf = (game: TrialGameId) => GAMES.find((g) => g.id === game)?.name ?? '';
const optionClass = (on: boolean) =>
  `flex rounded-2xl text-left ${on ? 'border-2 border-accent bg-[#fbecea]' : 'border border-line bg-white'}`;
const pillClass = (on: boolean) =>
  `min-h-11 min-w-16 rounded-full border px-3.5 font-semibold ${on ? 'border-ink bg-ink text-white' : 'border-field bg-white text-ink'}`;
const primaryClass = 'flex min-h-12 w-full items-center justify-center rounded-xl bg-accent px-4 font-semibold text-white disabled:opacity-60';

export function soloView(ctx: ViewContext): GameView {
  let state: PublicState | null = null;
  let me = '';
  let choice: Choice = { game: 'knight-tour', size: 8, ranked: false };
  let choosing = false;
  let preparing = false;
  let statusBox: { round: number; el: HTMLElement } | null = null;
  let kept: { round: number; board: BoardKey; before: LocalMark | undefined } | null = null;
  let boardView: { game: TrialGameId; view: TrialBoardView } | null = null;

  const choose = h('section', { class: 'flex flex-col gap-4', 'aria-label': 'Elegir prueba' });
  const play = h('section', { class: 'flex flex-col gap-3', 'aria-label': 'Intento' });
  const result = h('section', { class: 'flex flex-col gap-4 rounded-3xl bg-ink p-5 text-white sm:p-7', 'aria-label': 'Resultado' });
  const el = h('div', { class: 'mx-auto flex w-full max-w-3xl flex-col gap-4' }, choose, play, result);

  const clock = h('p', { class: 'font-display text-3xl leading-none font-bold text-accent tabular-nums' });
  const boardSlot = h('div');
  const playTitle = h('h1', { class: 'font-display text-xl leading-tight font-bold sm:text-3xl' });
  const playMode = h('p', { class: 'text-sm text-muted' });
  const hint = h('p', { class: 'rounded-xl bg-paper px-3 py-2 text-sm' });
  const quit = h('button', { type: 'button', class: `${secondaryClass} min-h-12` }, 'Rendirme');
  quit.addEventListener('click', () => ctx.send({ t: 'quit' }));
  play.append(
    h(
      'div',
      { class: 'flex items-end justify-between gap-3' },
      h('div', { class: 'min-w-0' }, playTitle, playMode),
      h('div', { class: 'flex-none text-right' }, h('p', { class: 'text-sm text-muted' }, 'Tu tiempo'), clock),
    ),
    hint,
    boardSlot,
    quit,
  );

  void ranked.loadAccount().then(refresh);

  function refresh(): void {
    if (state && el.isConnected) render(state, me);
  }

  async function start(): Promise<void> {
    if (preparing) return;
    const { game, size } = choice;
    if (!choice.ranked || !ranked.accountName()) {
      ctx.send({ t: 'start', game, size }) || ctx.toast('Sin conexión. Reintentando…');
      return;
    }
    preparing = true;
    const outcome = await ranked.ticket(game, size);
    preparing = false;
    if ('ticket' in outcome) {
      ctx.send({ t: 'start', game, size, ticket: outcome.ticket }) || ctx.toast('Sin conexión. Reintentando…');
      return;
    }
    const problem = TICKET_ERRORS[outcome.error];
    if (problem) ctx.toast(problem);
    refresh();
  }

  function openChoose(trial: PublicTrial, attempt: PublicAttempt): void {
    choosing = true;
    choice = { game: trial.game, size: trial.size, ranked: attempt.ranked };
    refresh();
  }

  function keepLocalMark(trial: PublicTrial, attempt: PublicAttempt): void {
    if (attempt.voided) {
      if (kept?.round === trial.round) restoreLocalMark(kept.board, kept.before);
      kept = null;
      return;
    }
    if (kept?.round === trial.round) return;
    const board = sizedBoard(trial.game, trial.size);
    const score = trial.game === KNIGHT_TOUR_ID ? { score: attempt.done } : {};
    const mark = markFrom({ won: attempt.status === 'won', timeMs: attempt.timeMs ?? 0, ...score });
    if (!board || !mark) return;
    kept = { round: trial.round, board, before: localMarks()[board] };
    saveLocalMark(board, mark);
  }

  function rankingStatus(trial: PublicTrial, attempt: PublicAttempt): HTMLElement | null {
    const board = sizedBoard(trial.game, trial.size);
    if (!attempt.ranked || attempt.voided || !board) return null;
    if (statusBox?.round !== trial.round) statusBox = { round: trial.round, el: rankedStatusBox(board, trial.round, attempt.playerId) };
    return statusBox.el;
  }

  function latest(): PublicAttempt | undefined {
    return state?.trial?.attempts.find((a) => a.playerId === me);
  }

  function renderChoose(): void {
    const active = document.activeElement;
    const focusKey = active instanceof HTMLElement && choose.contains(active) ? active.dataset['key'] : undefined;
    const game = GAMES.find((g) => g.id === choice.game) ?? GAMES[0]!;
    const account = ranked.accountName();
    const cards = GAMES.map((g) => {
      const art = h(
        'span',
        { class: 'grid size-14 grid-cols-4 overflow-hidden rounded-[10px] sm:size-22', 'aria-hidden': 'true' },
        Array.from({ length: 16 }, (_, i) => {
          const cell = h('span');
          cell.style.background = ((i % 4) + Math.floor(i / 4)) % 2 ? g.dark : g.light;
          return cell;
        }),
      );
      const on = g.id === choice.game;
      const card = h('button', { type: 'button', class: `${optionClass(on)} flex-col items-start gap-2.5 p-3`, 'aria-pressed': String(on), 'data-key': `game-${g.id}` }, art, h('span', { class: 'font-semibold' }, g.name));
      card.addEventListener('click', () => {
        choice = { ...choice, game: g.id, size: g.sizes.includes(choice.size) ? choice.size : (g.sizes.at(-1) as number) };
        renderChoose();
      });
      return card;
    });
    const sizes = game.sizes.map((size) => {
      const on = size === choice.size;
      const pill = h('button', { type: 'button', class: pillClass(on), 'aria-pressed': String(on), 'data-key': `size-${size}` }, `${size}×${size}`);
      pill.addEventListener('click', () => {
        choice = { ...choice, size };
        renderChoose();
      });
      return pill;
    });
    const modes = [
      { ranked: false, title: 'Práctica', sub: 'Sin presión. No cuenta para el ranking.' },
      { ranked: true, title: 'Intento con ranking', sub: 'Tu tiempo entra al ranking público si pasa la revisión.' },
    ].map((m) => {
      const on = m.ranked === choice.ranked;
      const dot = h('span', { class: `size-5 flex-none rounded-full ${on ? 'border-[6px] border-accent' : 'border-2 border-[#8a8f99]'}`, 'aria-hidden': 'true' });
      const option = h(
        'button',
        { type: 'button', role: 'radio', 'data-key': `mode-${m.ranked}`, 'aria-checked': String(on), class: `${optionClass(on)} min-h-15 w-full items-center gap-3 px-3.5 py-2.5` },
        dot,
        h('span', { class: 'flex-1' }, h('span', { class: 'block font-semibold' }, m.title), h('span', { class: 'block text-sm text-muted' }, m.sub)),
      );
      option.addEventListener('click', () => {
        choice = { ...choice, ranked: m.ranked };
        renderChoose();
      });
      return option;
    });
    const rankedReady = choice.ranked && account !== null;
    const notice = !choice.ranked
      ? null
      : account
        ? h('p', { class: 'rounded-2xl bg-[#dcebe3] px-3.5 py-3 text-[#1f5a40]' }, 'Juegas como ', h('strong', {}, `@${account}`))
        : h(
            'div',
            { class: 'flex flex-col gap-2 rounded-2xl bg-[#fff4dc] px-3.5 py-3' },
            h('p', {}, h('strong', {}, 'Sin cuenta, tu marca queda solo para ti. '), 'Para entrar al ranking necesitas una cuenta: un identificador y un código de recuperación, sin contraseña.'),
            h('a', { href: '/cuenta', 'data-key': 'account', class: 'flex min-h-11 items-center justify-center rounded-xl bg-ink font-semibold text-white' }, 'Crear cuenta'),
          );
    const go = h(
      'button',
      { type: 'button', class: primaryClass, 'data-key': 'start' },
      rankedReady ? 'Seguir al intento con ranking' : choice.ranked ? 'Jugar como práctica, sin ranking' : `Empezar práctica · ${game.name} ${choice.size}×${choice.size}`,
    );
    go.addEventListener('click', () => void start());
    choose.replaceChildren(
      h('h1', { class: 'font-display text-3xl leading-tight font-bold sm:text-5xl' }, 'En solitario'),
      h('div', { class: 'grid grid-cols-2 gap-2' }, cards),
      h('div', { class: 'flex flex-col gap-1.5' }, h('p', { class: 'text-sm text-muted' }, 'Tamaño del tablero'), h('div', { class: 'flex flex-wrap gap-2' }, sizes)),
      h('div', { class: 'flex flex-col gap-2', role: 'radiogroup', 'aria-label': 'Modo' }, modes),
      ...(notice ? [notice] : []),
      go,
      h('p', { class: 'text-center text-sm text-muted' }, 'Cada intento empieza distinto, y tu reloj corre desde que empiezas.'),
      h(
        'nav',
        { class: 'flex flex-wrap justify-center gap-x-5', 'aria-label': 'Récords y ranking' },
        h('a', { href: '/records', 'data-key': 'records', class: 'flex min-h-11 items-center font-semibold underline underline-offset-4' }, 'Mis récords'),
        h('a', { href: '/ranking', 'data-key': 'ranking', class: 'flex min-h-11 items-center font-semibold underline underline-offset-4' }, 'Ver el ranking público'),
      ),
    );
    if (focusKey) choose.querySelector<HTMLElement>(`[data-key="${focusKey}"]`)?.focus();
  }

  function renderPlay(attempt: PublicAttempt): void {
    const trial = state?.trial;
    const board = trial?.mine;
    if (!trial || !board) return;
    if (boardView?.game !== board.game) {
      boardView = { game: board.game, view: board.game === KNIGHT_TOUR_ID ? knightBoard(ctx) : squareBoard(ctx) };
      boardSlot.replaceChildren(boardView.view.el);
    }
    boardView.view.render(board, attempt.status === 'playing');
    playTitle.textContent = `${nameOf(board.game)} · ${board.size}×${board.size}`;
    playMode.textContent = `${attempt.ranked ? 'Intento con ranking' : 'Práctica'} · solo tú`;
    if (board.game === KNIGHT_TOUR_ID) hint.replaceChildren('Esta vez sales de ', h('strong', {}, squareName(board.path[0] as number, board.size)), '. Toca un punto rojo para saltar.');
    else hint.replaceChildren(`Suma ${magicSum(board.size)} en cada fila, columna y diagonal. Las casillas oscuras vienen dadas.`);
  }

  function renderResult(attempt: PublicAttempt): void {
    const trial = state?.trial;
    if (!trial) return;
    const knight = trial.game === KNIGHT_TOUR_ID;
    const title =
      attempt.status === 'won' ? (knight ? 'Completaste el recorrido' : 'Resolviste el cuadrado') : attempt.status === 'stuck' ? 'Te quedaste sin salidas' : 'Te rendiste';
    const again = h('button', { type: 'button', class: primaryClass }, 'Otro intento');
    again.addEventListener('click', () => {
      if (attempt.ranked && !ranked.accountName()) return openChoose(trial, attempt);
      choice = { game: trial.game, size: trial.size, ranked: attempt.ranked };
      void start();
    });
    const change = h('button', { type: 'button', class: 'min-h-12 rounded-xl border border-muted px-4 font-semibold text-white' }, 'Cambiar de prueba');
    change.addEventListener('click', () => openChoose(trial, attempt));
    keepLocalMark(trial, attempt);
    const status = rankingStatus(trial, attempt);
    result.replaceChildren(
      h(
        'div',
        {},
        h('p', { class: 'text-sm text-white/75' }, `${nameOf(trial.game)} · ${trial.size}×${trial.size} · ${attempt.ranked ? 'intento con ranking' : 'práctica'}`),
        h('h1', { class: 'font-display text-3xl leading-tight font-bold sm:text-4xl' }, title),
      ),
      h(
        'div',
        { class: 'flex flex-col items-start gap-2 rounded-2xl bg-[#2a2c32] p-5' },
        h('p', { class: 'text-sm text-white/75' }, 'Tu tiempo'),
        h('p', { class: 'font-display text-6xl leading-none font-bold tabular-nums' }, formatTime(attempt.timeMs ?? 0)),
        attempt.status === 'won' ? null : h('p', { class: 'text-white/75' }, knight ? `Llegaste a ${attempt.done} de ${attempt.total} casillas.` : `Llenaste ${attempt.done} de ${attempt.total} casillas.`),
        attempt.voided ? h('p', { class: 'font-semibold text-[#f2b632]' }, 'Este intento no es válido.') : null,
      ),
      ...(status ? [status] : []),
      h('div', { class: 'grid gap-2 sm:grid-cols-2' }, again, change),
    );
  }

  function render(next: PublicState, myId: string): void {
    state = next;
    me = myId;
    document.title = 'En solitario · Pawnguin';
    const attempt = latest();
    const playing = attempt?.status === 'playing';
    if (playing) choosing = false;
    const screen = playing ? 'play' : attempt && !choosing ? 'result' : 'choose';
    choose.hidden = screen !== 'choose';
    play.hidden = screen !== 'play';
    result.hidden = screen !== 'result';
    if (screen === 'choose') renderChoose();
    else if (attempt && screen === 'play') renderPlay(attempt);
    else if (attempt) renderResult(attempt);
    tick();
  }

  function tick(): void {
    const attempt = latest();
    if (attempt?.status === 'playing') clock.textContent = formatTime(ctx.serverNow() - attempt.startedAt);
  }

  return { el, render, tick };
}
