import { renderSVG } from 'uqr';
import { GAME_IDS, type ErrorReason, type GameId, type PublicState, type RejectReason, type ServerMessage } from '../shared/protocol';
import { isDuelGame } from '../shared/games/duels';
import { isTrialGame } from '../shared/games/trials';
import { teamOf } from '../shared/competition/teams';
import { RoomConnection, type ConnectionStatus } from './connection';
import { h, header } from './dom';
import { savedName } from './storage';
import { competitionView } from './views/competition';
import { currentTeams } from './views/competition-result';
import { duelView, sideNames } from './views/duel';
import { knightView } from './views/knight';
import { soloView } from './views/solo';
import { squareView } from './views/square';
import { TEAM_LOOKS } from './views/teams';
import { threeView } from './views/three';
import { AVATAR_COLORS, nameOf, type GameView, type ViewContext } from './views/types';

const STATUS_TEXT: Record<ConnectionStatus, string> = {
  connecting: 'Conectando…',
  live: 'En vivo',
  reconnecting: 'Reconectando…',
  gone: 'Sala cerrada',
  full: 'Sala llena',
  closed: 'Desconectado',
};

const REJECT_TEXT: Record<RejectReason, string> = {
  'not-seated': 'Siéntate en el tablero para jugar.',
  'not-your-turn': 'Todavía no es tu turno.',
  occupied: 'Esa casilla ya está ocupada.',
  'game-over': 'La partida terminó. Empieza otra.',
  'bad-move': 'Esa jugada no vale.',
  'no-free-seat': 'Los dos asientos están ocupados.',
  'waiting-for-players': 'Esperen a que los dos jugadores estén en la mesa.',
  'seat-held': 'Ese asiento se guarda unos segundos por si su dueño vuelve.',
  'game-in-progress': 'Terminen la partida antes de empezar otra.',
  'not-host': 'Solo quien está a cargo de la sala elige el juego y abre rondas.',
  'no-attempt': 'Toca Empezar para jugar esta ronda.',
  'already-played': 'Ya jugaste esta ronda. Espera la próxima.',
  'fixed-cell': 'Esa casilla viene dada y no se cambia.',
  'move-limit': 'Llegaste al máximo de jugadas de este intento.',
  'too-soon': 'Espera unos segundos antes de otro intento.',
  'must-capture': 'Hay que capturar, y con la jugada que coma más fichas.',
  'not-started': 'La partida empieza con la primera jugada.',
  'too-few-players': 'Para competir hacen falta al menos 2 personas conectadas.',
  'no-match': 'Esa partida ya no está disponible.',
  'not-in-competition': 'No estás jugando esta competencia.',
  'competition-over': 'La competencia ya terminó.',
  'no-team': 'Ese equipo ya no está en juego.',
  'too-few-teams': 'Hacen falta al menos 2 equipos con alguien conectado.',
};

const TRIAL_REJECT_TEXT: Partial<Record<RejectReason, string>> = {
  occupied: 'Ya pasaste por esa casilla.',
  'game-over': 'Tu intento ya terminó.',
  'game-in-progress': 'Alguien sigue jugando esta ronda. Esperen a que termine.',
};

const ERROR_TEXT: Partial<Record<ErrorReason, string>> = {
  'room-full': 'La sala está llena.',
  'rate-limited': 'Vas muy rápido. Espera un momento.',
};

const GAMES: Record<GameId, { name: string; sub: string; dark: string; light: string; view: (ctx: ViewContext) => GameView }> = {
  'knight-tour': { name: 'Salto del caballo', sub: 'Todos a la vez, cada uno con su reloj', dark: '#3f5f7f', light: '#e8e1d0', view: knightView },
  'magic-square': { name: 'Cuadrado mágico', sub: 'Prueba individual con tiempo', dark: '#c8352a', light: '#f3d5cf', view: squareView },
  checkers: { name: 'Damas', sub: 'Partida de a dos con reloj', dark: '#1c1d21', light: '#c8352a', view: duelView('checkers') },
  chess: { name: 'Ajedrez', sub: 'Partida de a dos con reloj', dark: '#7a95b0', light: '#e8e1d0', view: duelView('chess') },
  'three-in-a-row': { name: 'Tres en línea', sub: 'Tablero de prueba de a dos', dark: '#1c1d21', light: '#e8e1d0', view: threeView },
};

const TICK_MS = 250;

function seatMarks(game: GameId): readonly string[] | null {
  if (isDuelGame(game)) return sideNames(game).map((side) => side.toLowerCase());
  return isTrialGame(game) ? null : ['X', 'O'];
}

export function renderRoom(root: HTMLElement, code: string, exists: boolean): () => void {
  const name = savedName();
  if (!exists) {
    root.replaceChildren(
      header(),
      h(
        'main',
        { class: 'mx-auto flex max-w-md flex-col gap-4 px-4 py-12' },
        h('h1', { class: 'font-display text-3xl font-bold' }, `No encontramos la sala ${code}`),
        h('p', { class: 'text-muted' }, 'Revisa el código o crea una sala nueva.'),
        h('a', { href: '/', class: 'font-semibold text-accent underline' }, 'Volver al inicio'),
      ),
    );
    return () => {};
  }

  const link = `${location.origin}/r/${code}`;
  let me = '';
  let state: PublicState | null = null;
  let offset = 0;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let view: { key: GameId | 'solo'; view: GameView } | null = null;
  let pickerOpen = false;

  const statusPill = h('span', { class: 'rounded-full bg-sand px-3 py-1 text-sm font-semibold text-muted', role: 'status' });
  const qr = h('div', { class: 'hidden rounded-2xl bg-white p-3', 'aria-label': `Código QR de ${link}`, role: 'img' });
  qr.innerHTML = renderSVG(link, { border: 1 });
  const qrButton = h('button', { type: 'button', class: 'min-h-11 rounded-xl border border-muted px-4 font-semibold text-white' }, 'Mostrar QR');
  qrButton.addEventListener('click', () => {
    qr.classList.toggle('hidden');
    qrButton.textContent = qr.classList.contains('hidden') ? 'Mostrar QR' : 'Ocultar QR';
  });
  const copyButton = h('button', { type: 'button', class: 'min-h-11 rounded-xl bg-white px-4 font-semibold text-ink' }, 'Copiar enlace');
  copyButton.addEventListener('click', () => {
    if (!navigator.clipboard) return toast(link);
    navigator.clipboard.writeText(link).then(
      () => toast('Enlace copiado.'),
      () => toast(link),
    );
  });

  const playersTitle = h('span', { class: 'text-sm text-muted' });
  const playerList = h('ul', { class: 'grid grid-cols-2 gap-2 lg:grid-cols-1 lg:gap-0' });
  const toastLine = h('p', {
    class: 'fixed inset-x-4 bottom-4 z-10 mx-auto max-w-md rounded-xl bg-ink px-4 py-3 text-center text-sm font-semibold text-white shadow-lg empty:hidden',
    role: 'alert',
  });

  const pickerLine = h('p', { class: 'text-sm text-muted' });
  const pickerToggle = h('button', { type: 'button', class: 'min-h-11 rounded-xl px-2 text-sm font-semibold text-accent underline' }, 'Cambiar de juego');
  pickerToggle.addEventListener('click', () => {
    pickerOpen = !pickerOpen;
    renderPicker();
  });
  const cards = GAME_IDS.map((game) => {
    const info = GAMES[game];
    const art = h(
      'span',
      { class: 'grid h-12 grid-cols-6 overflow-hidden rounded-xl sm:h-20', 'aria-hidden': 'true' },
      Array.from({ length: 18 }, (_, i) => {
        const square = h('span');
        square.style.background = ((i % 6) + Math.floor(i / 6)) % 2 ? info.dark : info.light;
        return square;
      }),
    );
    const card = h(
      'button',
      { type: 'button', class: 'flex flex-col gap-2 rounded-2xl border border-line bg-white p-2.5 text-left disabled:cursor-default sm:gap-3 sm:p-4' },
      art,
      h('span', { class: 'flex flex-col' }, h('span', { class: 'font-display text-base leading-tight font-semibold sm:text-xl' }, info.name), h('span', { class: 'hidden text-sm text-muted sm:block' }, info.sub)),
    );
    card.addEventListener('click', () => {
      pickerOpen = false;
      connection.send({ t: 'pick', game });
    });
    return { game, card };
  });
  const cardGrid = h('div', { class: 'grid grid-cols-3 gap-2 sm:gap-3' }, cards.map((c) => c.card));
  const picker = h(
    'section',
    { class: 'flex flex-col gap-3', 'aria-label': 'Elegir juego' },
    h('div', { class: 'flex flex-wrap items-center justify-between gap-2' }, pickerLine, pickerToggle),
    cardGrid,
  );
  const gameSlot = h('div');
  const roomPanel = h(
    'section',
    { class: 'order-2 flex flex-col gap-4 lg:order-1 lg:w-80 lg:flex-none', 'aria-label': 'Sala' },
    h(
      'div',
      { class: 'flex flex-col gap-3 rounded-3xl bg-ink p-5 text-white' },
      h('p', { class: 'text-sm text-white/75' }, 'Código de la sala'),
      h('p', { class: 'font-display text-6xl leading-none font-bold tracking-[0.08em]', 'data-testid': 'room-code' }, code),
      h('p', { class: 'text-sm text-white/75' }, 'Quien abra el enlace o lea el QR entra directo desde su teléfono o su navegador.'),
      h('div', { class: 'flex flex-wrap gap-2' }, copyButton, qrButton),
      qr,
    ),
    h(
      'div',
      { class: 'flex flex-col gap-2' },
      h('div', { class: 'flex items-baseline justify-between' }, h('h2', { class: 'font-display text-xl font-semibold' }, 'En la sala'), playersTitle),
      playerList,
    ),
  );

  root.replaceChildren(
    header(statusPill),
    h(
      'main',
      { class: 'mx-auto flex max-w-7xl flex-col gap-6 px-4 py-5 lg:flex-row lg:items-start lg:gap-8 lg:px-6 lg:py-8' },
      roomPanel,
      toastLine,
      h('section', { class: 'order-1 flex min-w-0 flex-1 flex-col gap-4 lg:order-2', 'aria-label': 'Juego' }, picker, gameSlot),
    ),
  );

  const ctx: ViewContext = {
    send: (message) => connection.send(message),
    toast,
    serverNow: () => Date.now() + offset,
  };

  function toast(text: string): void {
    toastLine.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastLine.textContent = ''), 3500);
  }

  function roundIdle(s: PublicState): boolean {
    if (s.competition) return false;
    if (s.trial) return s.trial.attempts.length === 0;
    return (s.duel?.plies ?? s.board?.moves ?? 0) === 0;
  }

  function renderPicker(): void {
    if (!state) return;
    const solo = state.mode === 'solo';
    const isHost = state.host === me;
    const info = GAMES[state.game];
    const open = isHost && (pickerOpen || roundIdle(state));
    pickerLine.textContent = isHost
      ? open
        ? solo
          ? 'Elige la prueba.'
          : 'Elige el juego: todos lo ven en su pantalla al instante.'
        : `Juego: ${info.name}`
      : `Juego: ${info.name} · elige ${nameOf(state, state.host)}`;
    pickerToggle.hidden = !isHost || roundIdle(state);
    pickerToggle.textContent = pickerOpen ? 'Cerrar' : 'Cambiar de juego';
    cardGrid.hidden = !open;
    cardGrid.classList.toggle('grid-cols-3', !solo);
    cardGrid.classList.toggle('grid-cols-2', solo);
    for (const { game, card } of cards) {
      card.hidden = solo && !isTrialGame(game);
      const current = game === state.game;
      card.setAttribute('aria-pressed', String(current));
      card.classList.toggle('border-accent', current);
      card.classList.toggle('shadow-[inset_0_0_0_1px_#c8352a]', current);
    }
  }

  function renderPlayers(s: PublicState): void {
    const online = s.players.filter((p) => p.online).length;
    const marks = s.competition ? null : seatMarks(s.game);
    const teams = currentTeams(s);
    playersTitle.textContent = online === 1 ? '1 conectado' : `${online} conectados`;
    playerList.replaceChildren(
      ...s.players.map((p, i) => {
        const seat = marks ? s.seats.indexOf(p.id) : -1;
        const team = teams ? teamOf(teams, p.id) : null;
        const tags = [p.id === me ? 'tú' : '', team ? `equipo ${TEAM_LOOKS[team].name}` : '', p.id === s.host ? 'a cargo' : '', marks && seat >= 0 ? `juega con ${marks[seat]}` : '', p.online ? '' : 'desconectado']
          .filter(Boolean)
          .join(' · ');
        const avatar = h('span', { class: 'flex size-8 flex-none items-center justify-center rounded-full text-sm font-semibold text-white', 'aria-hidden': 'true' }, Array.from(p.name)[0]?.toUpperCase() ?? '?');
        avatar.style.background = AVATAR_COLORS[i % AVATAR_COLORS.length] ?? '#5a5f6b';
        return h(
          'li',
          { class: `flex items-center gap-3 rounded-xl bg-paper p-2 lg:rounded-none lg:border-b lg:border-sand lg:bg-transparent lg:px-0 ${p.online ? '' : 'opacity-55'}` },
          avatar,
          h('span', { class: 'min-w-0' }, h('span', { class: 'block truncate font-semibold' }, p.name), h('span', { class: 'block text-sm text-muted' }, tags || (marks ? 'mirando' : 'en la sala'))),
        );
      }),
    );
  }

  function render(): void {
    if (!state) return;
    const solo = state.mode === 'solo';
    const key = solo ? 'solo' : state.game;
    if (view?.key !== key) {
      view = { key, view: solo ? soloView(ctx) : competitionView(ctx, GAMES[state.game].name, GAMES[state.game].view(ctx)) };
      gameSlot.replaceChildren(view.view.el);
      pickerOpen = false;
    }
    roomPanel.hidden = solo;
    picker.hidden = solo;
    renderPicker();
    renderPlayers(state);
    view.view.render(state, me);
  }

  const ticker = setInterval(() => view?.view.tick?.(), TICK_MS);

  const connection = new RoomConnection(code, name, {
    status(status) {
      statusPill.textContent = STATUS_TEXT[status];
      statusPill.className = `rounded-full px-3 py-1 text-sm font-semibold ${status === 'live' ? 'bg-[#dcefe5] text-[#2f7a5a]' : 'bg-sand text-muted'}`;
      if (status === 'gone') toast('Esta sala se cerró por inactividad.');
      if (status === 'full') toast('La sala está llena.');
    },
    message(message: ServerMessage) {
      switch (message.t) {
        case 'welcome':
          me = message.you.id;
          state = message.state;
          offset = message.state.now - Date.now();
          break;
        case 'state':
          state = message.state;
          offset = message.state.now - Date.now();
          break;
        case 'rejected':
          toast((state && isTrialGame(state.game) ? TRIAL_REJECT_TEXT[message.reason] : undefined) ?? REJECT_TEXT[message.reason]);
          break;
        case 'error':
          toast(ERROR_TEXT[message.reason] ?? 'La sala no entendió ese mensaje.');
          break;
      }
      render();
    },
  });
  connection.start();
  return () => {
    clearTimeout(toastTimer);
    clearInterval(ticker);
    connection.stop();
  };
}
