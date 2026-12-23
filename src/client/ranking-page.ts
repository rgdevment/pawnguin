import { boardGame, isBoardKey, type BoardKey, type Mark, type RankedGame } from '../shared/boards';
import { api, currentHandle } from './account';
import { h, header } from './dom';
import { localMarks } from './local-marks';
import { GAME_LABELS, backLink, boardSize, boardsOf, formatMark, pills, rankBadge, segmented } from './ui';

interface Entry extends Mark {
  rank: number;
  handle: string;
}

export interface MyBoardRecords {
  personal: (Mark & { at: number }) | null;
  public: (Mark & { at: number; state: string; attemptId: string | null }) | null;
  rank: number | null;
  inReview: boolean;
  pendingAt: number | null;
  pendingAttemptId: string | null;
}

const FLAG_ICON =
  '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"></path><path d="M5 4h11l-2 4 2 4H5"></path></svg>';

export function renderRanking(root: HTMLElement, go: (path: string) => void, requested: string | null): () => void {
  const board: BoardKey = isBoardKey(requested) ? requested : 'knight-tour-8';
  const game = boardGame(board);
  let disposed = false;
  const list = h('ol', { class: 'flex flex-col', 'aria-live': 'polite' }, h('li', { class: 'py-3 text-muted' }, 'Cargando…'));
  const notice = h('div', { role: 'status' });
  const mineBox = h('div', { class: 'mt-auto' });

  root.replaceChildren(
    header(),
    h(
      'main',
      { class: 'mx-auto flex min-h-[70vh] w-full max-w-[760px] flex-col gap-3 px-4 py-4 sm:px-6 sm:py-8' },
      backLink('/', 'Pawnguin'),
      h('h1', { class: 'font-display text-[32px] leading-none font-bold sm:text-5xl' }, 'Ranking'),
      segmented<RankedGame>(
        (['knight-tour', 'magic-square'] as const).map((value) => ({ value, label: GAME_LABELS[value] })),
        game,
        (value) => go(`/ranking/${boardsOf(value).at(-1)}`),
      ),
      pills<BoardKey>(
        boardsOf(game).map((value) => ({ value, label: boardSize(value) })),
        board,
        (value) => go(`/ranking/${value}`),
      ),
      list,
      notice,
      mineBox,
      h('p', { class: 'text-center text-sm text-muted' }, 'Solo entran intentos con cuenta que pasan la revisión. Ninguna IA juega ni ayuda: todo lo haces tú.'),
    ),
  );

  void load();
  return () => void (disposed = true);

  async function load(): Promise<void> {
    const [top, handle] = await Promise.all([api<{ entries: Entry[] }>(`/api/records/${board}`), currentHandle()]);
    if (disposed) return;
    void renderMine(handle);
    if (!top.ok) {
      list.replaceChildren(h('li', { class: 'py-3 text-accent' }, 'No pudimos cargar el ranking.'));
      return;
    }
    if (top.body.entries.length === 0) {
      list.replaceChildren(h('li', { class: 'py-3 text-muted' }, 'Todavía no hay marcas en este tablero. La primera puede ser la tuya.'));
      return;
    }
    list.replaceChildren(...top.body.entries.map((entry) => row(entry, handle)));
  }

  function row(entry: Entry, handle: string | null): HTMLElement {
    const time = h('span', { class: 'shrink-0 font-display font-bold tabular-nums' }, formatMark(entry));
    const li = h(
      'li',
      { class: 'flex min-h-[46px] items-center gap-2.5 border-b border-sand' },
      rankBadge(entry.rank),
      h('span', { class: 'min-w-0 flex-1 truncate font-semibold' }, `@${entry.handle}`),
      time,
    );
    if (!handle || handle === entry.handle) return li;
    const flag = h('button', {
      type: 'button',
      class: 'flex size-11 shrink-0 items-center justify-center rounded-xl text-muted disabled:text-field',
      'aria-label': `Reportar el récord de @${entry.handle}`,
    });
    flag.innerHTML = FLAG_ICON;
    flag.addEventListener('click', async () => {
      flag.disabled = true;
      const res = await api<{ hidden: boolean }>(`/api/records/${board}/report`, { method: 'POST', body: { handle: entry.handle } });
      if (!res.ok) {
        flag.disabled = false;
        const text = res.status === 401 ? 'Tu sesión se cerró. Entra de nuevo en «Tu cuenta» para reportar.' : 'No pudimos enviar el reporte. Inténtalo de nuevo.';
        notice.replaceChildren(h('p', { class: 'rounded-xl bg-accent-soft px-3.5 py-2.5 text-sm' }, text));
        return;
      }
      if (!res.body.hidden) {
        flag.setAttribute('aria-label', `Ya enviaste tu reporte de @${entry.handle}`);
        notice.replaceChildren(
          h('p', { class: 'rounded-xl bg-ink px-3.5 py-2.5 text-sm text-white' }, 'Gracias, recibimos tu reporte. El récord sigue en el ranking: pasa a revisión cuando lo reportan varias personas.'),
        );
        return;
      }
      flag.setAttribute('aria-label', 'Récord en revisión');
      time.replaceWith(h('span', { class: 'shrink-0 rounded-full bg-[#fff4dc] px-2 py-0.5 text-[13px] font-semibold text-[#7a5200]' }, 'En revisión'));
      notice.replaceChildren(h('p', { class: 'rounded-xl bg-ink px-3.5 py-2.5 text-sm text-white' }, 'Gracias. Ese récord queda en revisión mientras lo miramos.'));
    });
    li.append(flag);
    return li;
  }

  async function renderMine(handle: string | null): Promise<void> {
    const box = (pos: string, who: string, value: string) =>
      h(
        'div',
        { class: 'flex items-center gap-2.5 rounded-[14px] bg-[#fbecea] px-3.5 py-3 shadow-[inset_0_0_0_2px_var(--color-accent)]' },
        h('span', { class: 'min-w-[2.6em] font-display text-lg font-bold' }, pos),
        h('span', { class: 'flex-1 font-semibold' }, who),
        h('span', { class: 'font-display font-bold tabular-nums' }, value),
      );
    if (!handle) {
      const local = localMarks()[board];
      mineBox.replaceChildren(
        h(
          'div',
          { class: 'flex flex-col gap-2 rounded-[14px] bg-[#fff4dc] px-3.5 py-3' },
          h('p', {}, h('strong', {}, 'Sin cuenta, tu marca queda solo para ti.'), local ? ` En este dispositivo: ${formatMark(local)}.` : ''),
          h('a', { href: '/cuenta', class: 'flex min-h-11 items-center justify-center rounded-xl bg-ink font-semibold text-white' }, 'Crear cuenta'),
        ),
      );
      return;
    }
    const mine = await api<MyBoardRecords>(`/api/records/${board}/me`);
    if (disposed || !mine.ok) return;
    const { public: pub, rank, inReview, personal } = mine.body;
    if (pub && rank) mineBox.replaceChildren(box(`${rank}.º`, `Tú · @${handle}`, formatMark(pub)));
    else if (inReview) mineBox.replaceChildren(box('—', `Tú · @${handle}`, 'En revisión'));
    else mineBox.replaceChildren(box('—', `Tú · @${handle}`, personal ? `${formatMark(personal)} · solo práctica` : 'Sin marca'));
  }
}
