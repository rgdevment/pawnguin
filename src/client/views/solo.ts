import { KNIGHT_TOUR_ID, squareName } from '../../shared/games/knight-tour';
import { magicSum } from '../../shared/games/magic-square';
import type { TrialGameId } from '../../shared/games/trials';
import type { PublicAttempt, PublicState } from '../../shared/protocol';
import { h } from '../dom';
import { ranked } from '../ranked';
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

  function start(): void {
    if (!choice.ranked || !ranked.accountName()) {
      ctx.send({ t: 'start', game: choice.game, size: choice.size }) || ctx.toast('Sin conexión. Reintentando…');
      return;
    }
    void ranked.ticket(choice.game, choice.size).then((ticket) => {
      if (!ticket) return ctx.toast('No pudimos preparar tu intento con ranking.');
      ctx.send({ t: 'start', game: choice.game, size: choice.size, ticket }) || ctx.toast('Sin conexión. Reintentando…');
    });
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
        ? h('p', { class: 'rounded-2xl bg-[#dcebe3] px-3.5 py-3 text-[#1f5a40]' }, 'Juegas como ', h('strong', {}, account))
        : h(
            'p',
            { class: 'rounded-2xl bg-[#fff4dc] px-3.5 py-3' },
            h('strong', {}, 'Sin cuenta, tu marca queda solo para ti. '),
            'Para entrar al ranking necesitas una cuenta: un identificador y un código de recuperación, sin contraseña.',
          );
    const go = h(
      'button',
      { type: 'button', class: primaryClass },
      rankedReady ? 'Seguir al intento con ranking' : choice.ranked ? 'Jugar como práctica, sin ranking' : `Empezar práctica · ${game.name} ${choice.size}×${choice.size}`,
    );
    go.addEventListener('click', start);
    choose.replaceChildren(
      h('h1', { class: 'font-display text-3xl leading-tight font-bold sm:text-5xl' }, 'En solitario'),
      h('div', { class: 'grid grid-cols-2 gap-2' }, cards),
      h('div', { class: 'flex flex-col gap-1.5' }, h('p', { class: 'text-sm text-muted' }, 'Tamaño del tablero'), h('div', { class: 'flex flex-wrap gap-2' }, sizes)),
      h('div', { class: 'flex flex-col gap-2', role: 'radiogroup', 'aria-label': 'Modo' }, modes),
      ...(notice ? [notice] : []),
      go,
      h('p', { class: 'text-center text-sm text-muted' }, 'Cada intento empieza distinto, y tu reloj corre desde que empiezas.'),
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
      choice = { game: trial.game, size: trial.size, ranked: attempt.ranked };
      start();
    });
    const change = h('button', { type: 'button', class: 'min-h-12 rounded-xl border border-muted px-4 font-semibold text-white' }, 'Cambiar de prueba');
    change.addEventListener('click', () => {
      choosing = true;
      choice = { game: trial.game, size: trial.size, ranked: attempt.ranked };
      render(state as PublicState, me);
    });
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
