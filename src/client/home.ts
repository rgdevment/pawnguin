import { cleanName, normalizeCode } from '../shared/protocol';
import { h, header } from './dom';
import { saveName, savedName } from './storage';

type Mode = 'create' | 'join';

const fieldClass =
  'min-h-12 w-full rounded-xl border border-field bg-white px-3.5 text-base text-ink placeholder:text-muted/70';
const primaryClass =
  'flex min-h-12 w-full items-center justify-center rounded-xl bg-accent px-4 font-semibold text-white disabled:opacity-60';

export function renderHome(root: HTMLElement, go: (path: string) => void, initialCode = ''): void {
  let mode: Mode = initialCode ? 'join' : 'create';
  const error = h('p', { class: 'min-h-5 text-sm text-accent', role: 'alert' });
  const nameInput = h('input', {
    id: 'name',
    class: fieldClass,
    autocomplete: 'nickname',
    maxlength: 24,
    required: true,
    placeholder: 'Cómo te verán los demás',
    value: savedName(),
  });
  const codeInput = h('input', {
    id: 'code',
    class: `${fieldClass} font-display text-2xl font-bold tracking-[0.12em] uppercase`,
    autocomplete: 'off',
    autocapitalize: 'characters',
    spellcheck: 'false',
    inputmode: 'text',
    maxlength: 6,
    placeholder: 'K7QX',
    value: initialCode,
  });
  const submit = h('button', { type: 'submit', class: primaryClass });
  const soloButton = h(
    'button',
    { type: 'button', class: 'flex min-h-12 w-full items-center justify-center rounded-xl border border-field bg-white px-4 font-semibold text-ink disabled:opacity-60' },
    'Jugar solo',
  );
  soloButton.addEventListener('click', () => void createRoom('solo'));
  const codeField = h(
    'div',
    { class: 'flex flex-col gap-1.5' },
    h('label', { for: 'code', class: 'text-sm text-muted' }, 'Código de la sala'),
    codeInput,
  );

  const tabs = (['create', 'join'] as const).map((value) =>
    h(
      'button',
      {
        type: 'button',
        role: 'tab',
        class: 'min-h-11 rounded-[11px] font-semibold',
        onclick: () => {
          mode = value;
          sync();
        },
      },
      value === 'create' ? 'Crear sala' : 'Unirme',
    ),
  );

  function sync(): void {
    tabs.forEach((tab, i) => {
      const active = (i === 0) === (mode === 'create');
      tab.setAttribute('aria-selected', String(active));
      tab.className = `min-h-11 rounded-[11px] font-semibold ${active ? 'bg-white text-ink shadow-sm' : 'text-muted'}`;
    });
    codeField.hidden = mode === 'create';
    submit.textContent = mode === 'create' ? 'Crear sala' : 'Entrar a la sala';
    error.textContent = '';
  }

  const form = h(
    'form',
    {
      class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6',
      novalidate: true,
      onsubmit: (event: Event) => {
        event.preventDefault();
        void onSubmit();
      },
    },
    codeField,
    h(
      'div',
      { class: 'flex flex-col gap-1.5' },
      h('label', { for: 'name', class: 'text-sm text-muted' }, 'Tu nombre'),
      nameInput,
    ),
    error,
    submit,
  );

  function namedPlayer(): boolean {
    const name = cleanName(nameInput.value);
    if (!name) {
      error.textContent = 'Escribe tu nombre para entrar.';
      nameInput.focus();
      return false;
    }
    saveName(name);
    return true;
  }

  async function onSubmit(): Promise<void> {
    if (!namedPlayer()) return;
    if (mode === 'join') {
      const code = normalizeCode(codeInput.value);
      if (!code) {
        error.textContent = 'El código tiene 4 letras o números, como K7QX.';
        codeInput.focus();
        return;
      }
      go(`/r/${code}`);
      return;
    }
    await createRoom('room');
  }

  async function createRoom(roomMode: 'room' | 'solo'): Promise<void> {
    if (roomMode === 'solo' && !namedPlayer()) return;
    submit.disabled = true;
    soloButton.disabled = true;
    try {
      const res = await fetch('/api/rooms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ mode: roomMode }) });
      const body = (await res.json()) as { code?: string };
      if (!res.ok || !body.code) throw new Error(String(res.status));
      go(`/r/${body.code}`);
    } catch {
      error.textContent = 'No pudimos crear la sala. Inténtalo de nuevo.';
      submit.disabled = false;
      soloButton.disabled = false;
    }
  }

  root.replaceChildren(
    header(),
    h(
      'main',
      { class: 'mx-auto flex max-w-md flex-col gap-5 px-4 py-6 sm:py-12' },
      h(
        'div',
        { class: 'flex flex-col gap-2' },
        h('h1', { class: 'font-display text-4xl leading-tight font-bold sm:text-5xl' }, 'Jueguen juntos, cada uno desde su pantalla'),
        h('p', { class: 'text-muted' }, 'Crea una sala y comparte el código o el QR. Quien entra ve la misma partida al instante.'),
      ),
      h('div', { role: 'tablist', class: 'grid grid-cols-2 gap-1 rounded-[14px] bg-sand p-1' }, tabs),
      form,
      h(
        'div',
        { class: 'flex flex-col gap-2 rounded-3xl border border-line p-4 sm:p-6' },
        h('p', { class: 'font-display text-lg font-semibold' }, 'En solitario'),
        h('p', { class: 'text-sm text-muted' }, 'Salto del caballo o cuadrado mágico, en práctica o por el ranking. Cada intento empieza distinto.'),
        soloButton,
      ),
    ),
  );
  sync();
}
