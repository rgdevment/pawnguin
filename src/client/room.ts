import { renderSVG } from 'uqr';
import type { ErrorReason, Mark, PublicState, RejectReason, ServerMessage } from '../shared/protocol';
import { RoomConnection, type ConnectionStatus } from './connection';
import { h, header } from './dom';
import { savedName } from './storage';

const MARKS = ['X', 'O'] as const;
const MARK_COLORS = ['text-accent', 'text-blue'] as const;
const AVATAR_COLORS = ['#c8352a', '#2f6fb3', '#a85a12', '#2f7a5a', '#7a4fb0', '#5a5f6b'];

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
  'waiting-for-players': 'Esperen a que se sienten los dos jugadores.',
  'seat-held': 'Ese asiento se guarda unos segundos por si su dueño vuelve.',
  'game-in-progress': 'Terminen la partida antes de empezar otra.',
};

const ERROR_TEXT: Partial<Record<ErrorReason, string>> = {
  'room-full': 'La sala está llena.',
  'rate-limited': 'Vas muy rápido. Espera un momento.',
};

const secondaryClass =
  'min-h-11 rounded-xl border border-line bg-white px-4 font-semibold text-ink disabled:opacity-50';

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
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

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
  const playerList = h('ul', { class: 'grid grid-cols-2 gap-2 sm:grid-cols-1 sm:gap-0' });
  const turnLine = h('p', { class: 'min-h-7 text-lg font-semibold', 'aria-live': 'polite' });
  const toastLine = h('p', { class: 'min-h-5 text-sm text-accent', role: 'alert' });
  const cells = Array.from({ length: 9 }, (_, i) =>
    h('button', {
      type: 'button',
      class:
        'flex aspect-square items-center justify-center rounded-2xl bg-white font-display text-5xl font-bold shadow-sm disabled:cursor-default sm:text-6xl',
      'aria-label': `Casilla ${i + 1}`,
      onclick: () => connection.send({ t: 'move', move: { cell: i }, clientTime: Date.now() }) || toast('Sin conexión. Reintentando…'),
    }),
  );
  const seatButton = h('button', { type: 'button', class: secondaryClass });
  const resetButton = h('button', { type: 'button', class: secondaryClass }, 'Nueva partida');
  resetButton.addEventListener('click', () => connection.send({ t: 'reset' }));
  const metaLine = h('p', { class: 'text-sm text-muted' });

  root.replaceChildren(
    header(statusPill),
    h(
      'main',
      { class: 'mx-auto flex max-w-6xl flex-col gap-6 px-4 py-5 sm:flex-row sm:items-start sm:gap-8 sm:px-6 sm:py-8' },
      h(
        'section',
        { class: 'flex flex-col gap-4 sm:w-96 sm:flex-none', 'aria-label': 'Sala' },
        h(
          'div',
          { class: 'flex flex-col gap-3 rounded-3xl bg-ink p-5 text-white' },
          h('p', { class: 'text-sm text-white/75' }, 'Código de la sala'),
          h('p', { class: 'font-display text-6xl leading-none font-bold tracking-[0.08em] sm:text-7xl', 'data-testid': 'room-code' }, code),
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
      ),
      h(
        'section',
        { class: 'flex min-w-0 flex-1 flex-col gap-4', 'aria-label': 'Tablero de prueba' },
        h('h1', { class: 'font-display text-3xl font-bold sm:text-4xl' }, 'Tablero de prueba'),
        h('p', { class: 'text-muted' }, 'Tres en línea para probar la sala: dos se sientan y el resto mira. La sala valida cada jugada.'),
        turnLine,
        h('div', { class: 'grid w-full max-w-sm grid-cols-3 gap-2 rounded-3xl bg-board p-2 sm:max-w-md', role: 'group', 'aria-label': 'Tablero' }, cells),
        toastLine,
        h('div', { class: 'flex flex-wrap gap-2' }, seatButton, resetButton),
        metaLine,
      ),
    ),
  );

  function toast(text: string): void {
    toastLine.textContent = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (toastLine.textContent = ''), 3500);
  }

  function nameOf(id: string | null | undefined): string {
    return state?.players.find((p) => p.id === id)?.name ?? 'Alguien';
  }

  function render(): void {
    if (!state) return;
    const { players, seats, board } = state;
    const mySeat = seats.indexOf(me);
    const online = new Set(players.filter((p) => p.online).map((p) => p.id));
    playersTitle.textContent = online.size === 1 ? '1 conectado' : `${online.size} conectados`;

    playerList.replaceChildren(
      ...players.map((p, i) => {
        const seat = seats.indexOf(p.id);
        const tags = [p.id === me ? 'tú' : '', seat >= 0 ? `juega con ${MARKS[seat]}` : '', p.online ? '' : 'desconectado']
          .filter(Boolean)
          .join(' · ');
        const avatar = h('span', {
          class: 'flex size-8 flex-none items-center justify-center rounded-full text-sm font-semibold text-white',
          'aria-hidden': 'true',
        }, Array.from(p.name)[0]?.toUpperCase() ?? '?');
        avatar.style.background = AVATAR_COLORS[i % AVATAR_COLORS.length] ?? '#5a5f6b';
        return h(
          'li',
          { class: `flex items-center gap-3 rounded-xl bg-paper p-2 sm:rounded-none sm:border-b sm:border-sand sm:bg-transparent sm:px-0 ${p.online ? '' : 'opacity-55'}` },
          avatar,
          h('span', { class: 'min-w-0' }, h('span', { class: 'block truncate font-semibold' }, p.name), h('span', { class: 'block text-sm text-muted' }, tags || 'mirando')),
        );
      }),
    );

    board.cells.forEach((mark: Mark | null, i) => {
      const cell = cells[i];
      if (!cell) return;
      const winning = board.outcome?.kind === 'win' && board.outcome.line.includes(i);
      cell.textContent = mark === null ? '' : MARKS[mark];
      cell.className = `flex aspect-square items-center justify-center rounded-2xl font-display text-5xl font-bold shadow-sm disabled:cursor-default sm:text-6xl ${
        winning ? 'bg-accent-soft' : 'bg-white'
      } ${mark === null ? '' : MARK_COLORS[mark]}`;
      cell.disabled = mark !== null || board.outcome !== null || mySeat !== board.turn || seats.includes(null);
      cell.setAttribute('aria-label', `Casilla ${i + 1}${mark === null ? ', libre' : `, ${MARKS[mark]}`}`);
    });

    if (board.outcome?.kind === 'win') {
      const winner = seats[board.outcome.seat];
      turnLine.textContent = winner === me ? '¡Ganaste!' : `Ganó ${nameOf(winner)} con ${MARKS[board.outcome.seat]}`;
    } else if (board.outcome?.kind === 'draw') {
      turnLine.textContent = 'Empate';
    } else if (seats.some((s) => s === null)) {
      turnLine.textContent = 'Esperando jugadores para los dos asientos';
    } else {
      const current = seats[board.turn];
      turnLine.textContent = current === me ? `Tu turno (${MARKS[board.turn]})` : `Turno de ${nameOf(current)} (${MARKS[board.turn]})`;
    }

    seatButton.textContent = mySeat >= 0 ? 'Dejar el asiento' : 'Sentarme a jugar';
    seatButton.disabled = mySeat < 0 && seats.every((owner) => owner !== null && online.has(owner));
    resetButton.disabled = mySeat < 0 || (board.moves > 0 && board.outcome === null);
    metaLine.textContent =
      board.lastMoveAt === null
        ? `Partida ${board.round}`
        : `Partida ${board.round} · ${board.moves} jugadas · última a las ${new Date(board.lastMoveAt).toLocaleTimeString()} (hora de la sala)`;
  }

  seatButton.addEventListener('click', () => {
    const seated = state?.seats.includes(me) ?? false;
    connection.send({ t: seated ? 'stand' : 'sit' });
  });

  const connection = new RoomConnection(code, name, {
    status(status) {
      statusPill.textContent = STATUS_TEXT[status];
      statusPill.className = `rounded-full px-3 py-1 text-sm font-semibold ${
        status === 'live' ? 'bg-[#dcefe5] text-[#2f7a5a]' : 'bg-sand text-muted'
      }`;
      if (status === 'gone') toast('Esta sala se cerró por inactividad.');
      if (status === 'full') toast('La sala está llena.');
    },
    message(message: ServerMessage) {
      switch (message.t) {
        case 'welcome':
          me = message.you.id;
          state = message.state;
          break;
        case 'state':
          state = message.state;
          break;
        case 'rejected':
          toast(REJECT_TEXT[message.reason]);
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
    connection.stop();
  };
}
