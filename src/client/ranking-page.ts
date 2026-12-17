import { BOARD_LABELS, RANKED_BOARDS, isBoardKey, type BoardKey, type Mark } from '../shared/boards';
import { api, currentHandle } from './account';
import { h, header } from './dom';
import { localMarks } from './local-marks';
import { formatMark } from './ui';

interface Entry extends Mark {
  rank: number;
  handle: string;
}

interface Mine {
  personal: Mark | null;
  public: (Mark & { state: string }) | null;
  inReview: boolean;
}

export function renderRanking(root: HTMLElement, go: (path: string) => void, requested: string | null): () => void {
  const board: BoardKey = isBoardKey(requested) ? requested : 'knight-tour-8';
  let disposed = false;
  const list = h('div', { class: 'flex flex-col gap-2', 'aria-live': 'polite' }, h('p', { class: 'text-muted' }, 'Cargando…'));
  const mineBox = h('div', { class: 'flex flex-col gap-2 rounded-3xl bg-paper p-4 sm:p-6' });
  const picker = h(
    'select',
    {
      id: 'board',
      class: 'min-h-12 w-full rounded-xl border border-field bg-white px-3 text-base',
      onchange: (event: Event) => go(`/ranking/${(event.target as HTMLSelectElement).value}`),
    },
    RANKED_BOARDS.map((key) => h('option', { value: key, selected: key === board }, BOARD_LABELS[key])),
  );

  root.replaceChildren(
    header(),
    h(
      'main',
      { class: 'mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6 sm:py-12' },
      h(
        'div',
        { class: 'flex flex-col gap-2' },
        h('h1', { class: 'font-display text-3xl font-bold sm:text-4xl' }, 'Ranking en solitario'),
        h(
          'p',
          { class: 'text-muted' },
          'Solo entran intentos con cuenta, verificados por la sala. Ninguna IA juega ni te ayuda: todo lo haces tú. Un intento con IA, bot o navegador automatizado se anula.',
        ),
      ),
      h('div', { class: 'flex flex-col gap-1.5' }, h('label', { for: 'board', class: 'text-sm text-muted' }, 'Juego'), picker),
      mineBox,
      list,
    ),
  );

  void load();
  return () => void (disposed = true);

  async function load(): Promise<void> {
    const [top, handle] = await Promise.all([api<{ entries: Entry[] }>(`/api/records/${board}`), currentHandle()]);
    if (disposed) return;
    renderMine(handle);
    if (!top.ok) {
      list.replaceChildren(h('p', { class: 'text-accent' }, 'No pudimos cargar el ranking.'));
      return;
    }
    if (top.body.entries.length === 0) {
      list.replaceChildren(h('p', { class: 'text-muted' }, 'Todavía no hay marcas en este juego. La primera puede ser la tuya.'));
      return;
    }
    list.replaceChildren(
      h(
        'ol',
        { class: 'flex flex-col divide-y divide-line rounded-3xl border border-line' },
        top.body.entries.map((entry) => row(entry, handle)),
      ),
    );
  }

  function row(entry: Entry, handle: string | null): HTMLElement {
    const reportButton =
      handle && handle !== entry.handle
        ? h('button', { type: 'button', class: 'min-h-11 shrink-0 rounded-xl px-3 text-sm font-semibold text-muted', 'aria-label': `Reportar la marca de @${entry.handle}` }, 'Reportar')
        : null;
    reportButton?.addEventListener('click', async () => {
      if (!confirm(`¿Reportar la marca de @${entry.handle}? Queda oculta hasta que la revisemos.`)) return;
      reportButton.disabled = true;
      const res = await api<{ hidden: boolean }>(`/api/records/${board}/report`, { method: 'POST', body: { handle: entry.handle } });
      reportButton.textContent = res.ok ? 'Reportada' : 'No se pudo';
    });
    return h(
      'li',
      { class: 'flex items-center gap-3 px-4 py-3' },
      h('span', { class: 'w-8 shrink-0 font-display text-lg font-bold text-muted' }, String(entry.rank)),
      h('span', { class: 'min-w-0 flex-1 truncate font-semibold' }, `@${entry.handle}`),
      h('span', { class: 'shrink-0 text-right tabular-nums' }, formatMark(entry)),
      reportButton,
    );
  }

  async function renderMine(handle: string | null): Promise<void> {
    if (!handle) {
      const local = localMarks()[board];
      mineBox.replaceChildren(
        h('h2', { class: 'font-semibold' }, 'Tu marca'),
        h('p', { class: 'text-sm text-muted' }, local ? `En este dispositivo: ${formatMark(local)}. Sin cuenta, queda solo como récord personal.` : 'Sin cuenta, tus marcas quedan solo en este dispositivo.'),
        h('a', { href: '/cuenta', class: 'font-semibold text-blue underline' }, 'Crea una cuenta para entrar al ranking'),
      );
      return;
    }
    const mine = await api<Mine>(`/api/records/${board}/me`);
    if (disposed || !mine.ok) return;
    const { personal, public: pub, inReview } = mine.body;
    const lines = [
      h('h2', { class: 'font-semibold' }, `Tu marca, @${handle}`),
      h('p', { class: 'text-sm' }, personal ? `Récord personal: ${formatMark(personal)}` : 'Aún no tienes marca en este juego.'),
      pub ? h('p', { class: 'text-sm' }, `En el ranking: ${formatMark(pub)}${pub.state === 'reported' ? ' (oculta mientras la revisamos)' : ''}`) : null,
      inReview ? h('p', { class: 'text-sm text-muted' }, 'Una de tus marcas está en revisión.') : null,
    ];
    mineBox.replaceChildren(...lines.filter((line) => line !== null));
  }
}
