import { RANKED_BOARDS, isBetter, type BoardKey, type Mark } from '../shared/boards';
import { api } from './account';
import { h, header } from './dom';
import { localMarks, type LocalMark } from './local-marks';
import type { MyBoardRecords } from './ranking-page';
import { backLink, darkClass, formatMark, ordinal, shortBoardLabel } from './ui';

interface Card {
  board: BoardKey;
  mark: Mark;
  note: string;
  fresh: boolean;
}

const FRESH_MS = 24 * 60 * 60 * 1000;

export function renderRecords(root: HTMLElement): () => void {
  let disposed = false;
  const owner = h('p', { class: 'text-[13px] text-muted' });
  const grid = h('div', { class: 'grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(200px,1fr))]' });
  const extra = h('div', { class: 'flex flex-col gap-2' });

  root.replaceChildren(
    header(),
    h(
      'main',
      { class: 'mx-auto flex min-h-[70vh] w-full max-w-[760px] flex-col gap-3.5 px-4 py-4 sm:px-6 sm:py-8' },
      backLink('/', 'Pawnguin'),
      h('div', {}, owner, h('h1', { class: 'font-display text-[32px] leading-none font-bold sm:text-5xl' }, 'Tus récords')),
      grid,
      extra,
      h('a', { href: '/ranking', class: `${darkClass} mt-auto` }, 'Ver el ranking público'),
    ),
  );

  void load();
  return () => void (disposed = true);

  async function load(): Promise<void> {
    const res = await api<{ handle: string; boards: (MyBoardRecords & { board: BoardKey })[] }>('/api/accounts/me/records');
    if (disposed) return;
    if (!res.ok) return showLocal();
    owner.textContent = `@${res.body.handle}`;
    const local = localMarks();
    const cards = res.body.boards.flatMap(({ board, personal, public: pub, rank, inReview, pendingAt }): Card[] => {
      const practice = local[board];
      if (practice && isBetter(practice, personal)) {
        const card = localCard(board, practice);
        const standing = rank && pub ? `${ordinal(rank)} del ranking con ${formatMark(pub)}` : inReview ? 'tu marca del ranking, en revisión' : null;
        return [standing ? { ...card, note: `${card.note} · ${standing}` } : card];
      }
      if (!personal) return [];
      const personalInReview = pendingAt !== null && personal.at === pendingAt;
      const note = personalInReview ? 'en revisión' : rank && pub ? `${ordinal(rank)} del ranking` : inReview ? 'en revisión' : 'solo práctica';
      return [{ board, mark: personal, note, fresh: Date.now() - personal.at < FRESH_MS }];
    });
    showCards(cards, 'Aún no tienes récords. Juega una prueba en solitario para estrenar el primero.');
  }

  function showLocal(): void {
    owner.textContent = 'En este dispositivo, sin cuenta';
    const marks = localMarks();
    const cards = RANKED_BOARDS.flatMap((board): Card[] => {
      const mark = marks[board];
      return mark ? [localCard(board, mark)] : [];
    });
    showCards(cards, 'Aún no tienes marcas en este dispositivo.');
    extra.replaceChildren(
      h(
        'div',
        { class: 'flex flex-col gap-2 rounded-[14px] bg-[#fff4dc] px-3.5 py-3' },
        h('p', {}, h('strong', {}, 'Sin cuenta, tus marcas quedan solo para ti.'), ' Crea una cuenta para sumarlas y entrar al ranking: un identificador y un código de recuperación, sin contraseña.'),
        h('a', { href: '/cuenta', class: 'flex min-h-11 items-center justify-center rounded-xl bg-ink font-semibold text-white' }, 'Crear cuenta'),
      ),
    );
  }

  function localCard(board: BoardKey, mark: LocalMark): Card {
    return { board, mark, note: 'solo en este dispositivo', fresh: Date.now() - mark.at < FRESH_MS };
  }

  function showCards(cards: Card[], empty: string): void {
    if (cards.length === 0) {
      grid.replaceChildren(h('p', { class: 'text-muted' }, empty));
      return;
    }
    grid.replaceChildren(
      ...cards.map(({ board, mark, note, fresh }) =>
        h(
          'div',
          { class: `rounded-2xl px-3.5 py-3 ${fresh ? 'bg-[#fbecea] shadow-[inset_0_0_0_2px_var(--color-accent)]' : 'bg-paper'}` },
          h('p', { class: 'text-[13px] text-muted' }, shortBoardLabel(board)),
          h('p', { class: 'font-display text-[28px] leading-tight font-bold tabular-nums' }, formatMark(mark)),
          h('p', { class: 'text-[13px] text-muted' }, fresh ? `${note} · hoy` : note),
        ),
      ),
    );
  }
}
