import { BOARD_LABELS, type BoardKey, type Mark } from '../shared/boards';
import { h, header } from './dom';
import { fieldClass, formatMark, primaryClass } from './ui';

const TOKEN_KEY = 'pawnguin:owner-token';

interface ReviewMark extends Mark {
  attemptId: string | null;
}

interface Item {
  handle: string;
  public: (ReviewMark & { state: string }) | null;
  pending: ReviewMark | null;
}

export function renderReview(root: HTMLElement): () => void {
  const main = h('main', { class: 'mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6 sm:py-12' });
  root.replaceChildren(header(), main);
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (token) void load(token);
  else askToken();
  return () => {};

  function askToken(message = ''): void {
    const input = h('input', { id: 'owner-token', type: 'password', class: fieldClass, autocomplete: 'off' });
    main.replaceChildren(
      h('h1', { class: 'font-display text-3xl font-bold' }, 'Revisar récords'),
      h(
        'form',
        {
          class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4',
          onsubmit: (event: Event) => {
            event.preventDefault();
            sessionStorage.setItem(TOKEN_KEY, input.value);
            void load(input.value);
          },
        },
        h('label', { for: 'owner-token', class: 'text-sm text-muted' }, 'Clave del dueño'),
        input,
        h('p', { class: 'min-h-5 text-sm text-accent', role: 'alert' }, message),
        h('button', { type: 'submit', class: primaryClass }, 'Entrar'),
      ),
    );
  }

  async function load(token: string): Promise<void> {
    const res = await fetch('/api/admin/reviews', { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      sessionStorage.removeItem(TOKEN_KEY);
      return askToken('La clave no es válida.');
    }
    const { boards } = (await res.json()) as { boards: { board: BoardKey; items: Item[] }[] };
    main.replaceChildren(
      h('h1', { class: 'font-display text-3xl font-bold' }, 'Revisar récords'),
      ...(boards.length === 0
        ? [h('p', { class: 'text-muted' }, 'No hay nada que revisar.')]
        : boards.map(({ board, items }) =>
            h(
              'section',
              { class: 'flex flex-col gap-2' },
              h('h2', { class: 'font-semibold' }, BOARD_LABELS[board]),
              items.map((item) => card(token, board, item)),
            ),
          )),
    );
  }

  function card(token: string, board: BoardKey, item: Item): HTMLElement {
    const decide = (target: 'public' | 'pending', mark: ReviewMark, approve: boolean) => async () => {
      await fetch('/api/admin/reviews', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ board, handle: item.handle, target, attemptId: mark.attemptId, approve }),
      });
      void load(token);
    };
    const actions = (label: string, target: 'public' | 'pending', mark: ReviewMark) =>
      h(
        'div',
        { class: 'flex flex-wrap items-center gap-2' },
        h('span', { class: 'flex-1 text-sm' }, `${label}: ${formatMark(mark)}`),
        h('button', { type: 'button', class: 'min-h-11 rounded-xl bg-ink px-3 text-sm font-semibold text-white', onclick: decide(target, mark, true) }, 'Aprobar'),
        h('button', { type: 'button', class: 'min-h-11 rounded-xl border border-field px-3 text-sm font-semibold', onclick: decide(target, mark, false) }, 'Quitar'),
      );
    return h(
      'div',
      { class: 'flex flex-col gap-2 rounded-2xl border border-line p-3' },
      h('p', { class: 'font-semibold' }, `@${item.handle}`),
      item.public?.state === 'reported' ? actions('Reportada', 'public', item.public) : null,
      item.pending ? actions('Sospechosa', 'pending', item.pending) : null,
    );
  }
}
