import { boardGame, type BoardKey, type Mark } from '../shared/boards';
import { api, currentHandle, rankedConfig } from './account';
import { h } from './dom';
import type { MyBoardRecords } from './ranking-page';
import { mountTurnstile, type TurnstileWidget } from './turnstile';
import { GAME_LABELS, boardSize, formatMark, ordinal, primaryClass } from './ui';

const snapshotKey = (board: BoardKey) => `pawnguin:before:${board}`;

// In sessionStorage so a reload in the middle of an attempt still knows what changed.
function saveSnapshot(board: BoardKey, before: MyBoardRecords | null): void {
  try {
    sessionStorage.setItem(snapshotKey(board), JSON.stringify(before));
  } catch {
    // Storage blocked: the result shows the current mark instead of what changed.
  }
}

function savedSnapshot(board: BoardKey): MyBoardRecords | null {
  try {
    return JSON.parse(sessionStorage.getItem(snapshotKey(board)) ?? 'null') as MyBoardRecords | null;
  } catch {
    return null;
  }
}

export type TicketError = 'no-account' | 'not-configured' | 'cancelled' | 'failed';
export type TicketOutcome = { ticket: string } | { error: TicketError };

const SHIELD_ICON =
  '<svg width="32" height="32" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="#f2b632" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"></path><path d="M9 12l2 2 4-4"></path></svg>';
const SHUFFLE_ICON =
  '<svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4v6h6"></path><path d="M20 20v-6h-6"></path><path d="M5 15a8 8 0 0 0 14 3"></path><path d="M19 9A8 8 0 0 0 5 6"></path></svg>';

function icon(svg: string): HTMLElement {
  const holder = h('span', { class: 'shrink-0' });
  holder.innerHTML = svg;
  return holder;
}

export function clientSignals(trigger: Event): { webdriver: boolean; trustedClick: boolean } {
  return { webdriver: navigator.webdriver === true, trustedClick: trigger.isTrusted };
}

/** Shows the screen before a ranked attempt and resolves with the ticket to send on `start`. */
export async function requestRankedTicket(board: BoardKey): Promise<TicketOutcome> {
  const [config, handle] = await Promise.all([rankedConfig(), currentHandle()]);
  if (!config?.siteKey) return { error: 'not-configured' };
  if (!handle) return { error: 'no-account' };
  const game = boardGame(board);

  const slot = h('div', { class: 'min-h-16' });
  const start = h('button', { type: 'button', class: primaryClass, disabled: true }, 'Completa la comprobación para empezar');
  const back = h('button', { type: 'button', class: 'flex min-h-11 items-center gap-1.5 self-start font-semibold' }, '‹ En solitario');
  const dialog = h(
    'dialog',
    { class: 'm-0 h-full max-h-none w-full max-w-none bg-white p-0 text-ink backdrop:bg-ink/40 sm:m-auto sm:h-auto sm:max-h-[90vh] sm:max-w-[560px] sm:rounded-3xl' },
    h(
      'div',
      { class: 'flex min-h-full flex-col gap-3.5 p-4 sm:p-6' },
      back,
      h(
        'div',
        {},
        h('p', { class: 'text-[13px] text-muted' }, `${GAME_LABELS[game]} · ${boardSize(board)} · @${handle}`),
        h('h1', { class: 'font-display text-[32px] leading-none font-bold' }, 'Antes de tu intento'),
      ),
      h(
        'div',
        { class: 'flex items-start gap-3.5 rounded-[18px] bg-ink p-4 text-white' },
        icon(SHIELD_ICON),
        h(
          'div',
          {},
          h('p', { class: 'font-display text-[21px] leading-tight font-bold' }, 'Ninguna IA juega ni ayuda: todo lo haces tú.'),
          h('p', { class: 'mt-1.5 text-[13px] text-[#d6d8de]' }, 'Es la regla del ranking. Un intento que no la cumpla no entra.'),
        ),
      ),
      h(
        'div',
        { class: 'flex items-start gap-3 rounded-2xl bg-paper p-3.5' },
        icon(SHUFFLE_ICON),
        h('p', {}, h('strong', {}, 'Cada intento empieza distinto.'), ' En el caballo sales de otra casilla; en el cuadrado mágico te toca otra variante. Memorizar no sirve.'),
      ),
      slot,
      h('div', { class: 'mt-auto flex flex-col gap-2' }, start, h('p', { class: 'text-center text-[13px] text-muted' }, 'El reloj corre desde que empiezas.')),
    ),
  );

  const closed = new AbortController();
  const cancelled = new Promise<null>((resolve) => {
    back.addEventListener('click', () => resolve(null), { once: true });
    dialog.addEventListener('cancel', () => resolve(null), { once: true });
    window.addEventListener('popstate', () => resolve(null), { once: true, signal: closed.signal });
  });
  document.body.append(dialog);
  dialog.showModal();
  let widget: TurnstileWidget | null = null;
  try {
    widget = await Promise.race([mountTurnstile(slot, config.siteKey, 'ranked'), cancelled]);
    if (!widget) return { error: 'cancelled' };
    if (!(await Promise.race([widget.token(), cancelled]))) return { error: 'cancelled' };
    start.disabled = false;
    start.textContent = 'Empezar intento';
    const click = await Promise.race([new Promise<Event>((resolve) => start.addEventListener('click', resolve, { once: true })), cancelled]);
    if (!click) return { error: 'cancelled' };
    start.disabled = true;
    // Read again: the first token may have expired while the player was reading.
    const turnstile = await Promise.race([widget.token(), cancelled]);
    if (!turnstile) return { error: 'cancelled' };
    const [res, before] = await Promise.all([
      api<{ ticket: string }>('/api/ranked/ticket', { method: 'POST', body: { game, turnstile, signals: clientSignals(click) } }),
      api<MyBoardRecords>(`/api/records/${board}/me`),
    ]);
    if (!res.ok) return { error: res.status === 401 ? 'no-account' : 'failed' };
    saveSnapshot(board, before.ok ? before.body : null);
    return { ticket: res.body.ticket };
  } catch {
    return { error: 'failed' };
  } finally {
    closed.abort();
    widget?.remove();
    dialog.close();
    dialog.remove();
  }
}

export type RankedStatus = { kind: 'ranked'; rank: number; mark: Mark } | { kind: 'review' } | { kind: 'unchanged'; mark: Mark | null };

const STATUS_POLLS = 5;
const STATUS_COLORS: Record<RankedStatus['kind'], string> = { ranked: 'bg-[#8fd3b0]', review: 'bg-[#f2b632]', unchanged: 'bg-sand' };
const STATUS_POLL_MS = 1200;

/** Compares against the records read before the attempt, never against this device's clock; it never says why a mark did not enter. */
export async function rankedStatus(board: BoardKey, before: MyBoardRecords | null): Promise<RankedStatus> {
  let last: MyBoardRecords | null = null;
  for (let i = 0; i < STATUS_POLLS; i++) {
    const res = await api<MyBoardRecords>(`/api/records/${board}/me`);
    if (res.ok) {
      last = res.body;
      if (!before) break;
      if (last.public && last.rank && last.public.at !== before.public?.at) return { kind: 'ranked', rank: last.rank, mark: last.public };
      if (last.pendingAt !== null && last.pendingAt !== before.pendingAt) return { kind: 'review' };
    }
    await new Promise((resolve) => setTimeout(resolve, STATUS_POLL_MS));
  }
  return { kind: 'unchanged', mark: last?.public ?? null };
}

export function rankedStatusBox(board: BoardKey): HTMLElement {
  const before = savedSnapshot(board);
  const title = h('p', { class: 'font-bold' }, 'Validando…');
  const text = h('p', { class: 'text-sm' }, 'Revisamos tu intento antes de publicarlo.');
  const spinner = h('span', { class: 'size-[22px] shrink-0 animate-spin rounded-full border-[3px] border-muted border-t-white motion-reduce:animate-none' });
  const box = h('div', { class: 'flex items-center gap-3 rounded-2xl bg-[#2a2c32] px-4 py-3.5 text-white', role: 'status' }, spinner, h('div', {}, title, text));
  void rankedStatus(board, before).then((status) => {
    spinner.remove();
    box.className = `flex items-center gap-3 rounded-2xl px-4 py-3.5 text-ink ${STATUS_COLORS[status.kind]}`;
    if (status.kind === 'ranked') {
      title.textContent = 'Entró al ranking';
      text.textContent = `Quedaste ${ordinal(status.rank)} en ${GAME_LABELS[boardGame(board)]} ${boardSize(board)}.`;
    } else if (status.kind === 'review') {
      title.textContent = 'En revisión';
      text.textContent = 'Tu marca se publicará cuando termine la revisión.';
    } else if (!before) {
      title.textContent = 'Tu marca en el ranking';
      text.textContent = status.mark ? `Es ${formatMark(status.mark)}.` : 'Aún no tienes una marca pública en este tablero.';
    } else {
      title.textContent = 'Tu marca del ranking no cambió';
      text.textContent = status.mark ? `Sigue siendo ${formatMark(status.mark)}.` : 'Este intento no entró al ranking.';
    }
  });
  return box;
}
