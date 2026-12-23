import { BOARD_LABELS } from '../shared/boards';
import { cachedHandle, checkSession, createAccount, login, logout, rankedConfig } from './account';
import { ACCOUNT_ERRORS, SESSION_CLOSED, codeField, noticeBox, recoveryCodeCard } from './account-ui';
import { renderCodeChange } from './code-change';
import { h, header } from './dom';
import { marksToClaim } from './local-marks';
import { mountTurnstile, type TurnstileWidget } from './turnstile';
import { fieldClass, formatMark, primaryClass, secondaryClass } from './ui';

type Tab = 'create' | 'login';

export function renderAccount(root: HTMLElement, go: (path: string) => void): () => void {
  let widget: TurnstileWidget | null = null;
  let disposed = false;
  const main = h('main', { class: 'mx-auto flex max-w-md flex-col gap-5 px-4 py-6 sm:py-12' });
  root.replaceChildren(header(), main);

  const cleanup = () => {
    disposed = true;
    widget?.remove();
  };

  const dropWidget = () => {
    widget?.remove();
    widget = null;
  };

  void checkSession().then((session) => {
    if (disposed) return;
    const handle = cachedHandle();
    if (handle) showSignedIn(handle);
    else if (session.ok && session.body.closed) showForms('login', SESSION_CLOSED);
    else showForms('create');
  });

  function showSignedIn(handle: string, notice?: string): void {
    dropWidget();
    main.replaceChildren(
      h('h1', { class: 'font-display text-3xl font-bold' }, 'Tu cuenta'),
      h(
        'div',
        { class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6' },
        notice ? noticeBox(notice) : null,
        h('p', { class: 'wrap-anywhere' }, 'Entraste como ', h('strong', {}, `@${handle}`), '.'),
        h('p', { class: 'text-sm text-muted' }, 'Puedes tener tu cuenta abierta en varios dispositivos a la vez: entra en cada uno con tu identificador y el mismo código de recuperación.'),
        h('a', { href: '/records', class: primaryClass }, 'Mis récords'),
        h('a', { href: '/ranking', class: secondaryClass }, 'Ver el ranking'),
        h(
          'button',
          {
            type: 'button',
            class: secondaryClass,
            onclick: async () => {
              await logout();
              showForms('login');
            },
          },
          'Salir de este dispositivo',
        ),
        h('button', { type: 'button', class: secondaryClass, onclick: () => showCodeChange(handle) }, 'Cambiar el código y cerrar las demás sesiones'),
      ),
    );
  }

  function showCodeChange(handle: string): void {
    renderCodeChange(main, handle, {
      isDisposed: () => disposed,
      onSignedIn: showSignedIn,
      onSignedOut: (notice) => showForms('login', notice),
    });
  }

  function showNewAccount(handle: string, code: string, claimed: string[]): void {
    dropWidget();
    recoveryCodeCard(
      main,
      `Listo, @${handle}`,
      'Este es tu código de recuperación. Guárdalo ahora: no lo volveremos a mostrar.',
      code,
      h('p', { class: 'text-sm text-muted' }, 'Con tu identificador y este código entras desde cualquier dispositivo. Sin él no podemos recuperar tu cuenta.'),
      claimed.length > 0
        ? h('p', { class: 'text-sm' }, `Sumamos tus marcas de este dispositivo: ${claimed.map((b) => BOARD_LABELS[b as keyof typeof BOARD_LABELS] ?? b).join(', ')}.`)
        : null,
      h('button', { type: 'button', class: primaryClass, onclick: () => go('/ranking') }, 'Ya lo guardé'),
    );
  }

  function showForms(tab: Tab, notice?: string): void {
    dropWidget();
    const error = h('p', { class: 'min-h-5 text-sm text-accent', role: 'alert' });
    const handleInput = h('input', {
      id: 'handle',
      class: fieldClass,
      autocomplete: 'username',
      autocapitalize: 'none',
      spellcheck: 'false',
      maxlength: 20,
      placeholder: 'tu_identificador',
    });
    const submit = h('button', { type: 'submit', class: primaryClass }, tab === 'create' ? 'Crear cuenta' : 'Entrar');
    const tabs = (['create', 'login'] as const).map((value) =>
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          'aria-selected': String(value === tab),
          class: `min-h-11 rounded-[11px] font-semibold ${value === tab ? 'bg-white text-ink shadow-sm' : 'text-muted'}`,
          onclick: () => showForms(value),
        },
        value === 'create' ? 'Crear cuenta' : 'Ya tengo cuenta',
      ),
    );
    const fields: (HTMLElement | null)[] = [
      h('div', { class: 'flex flex-col gap-1.5' }, h('label', { for: 'handle', class: 'text-sm text-muted' }, 'Identificador'), handleInput),
    ];
    let codeInput: HTMLInputElement | null = null;
    let claimBox: HTMLInputElement | null = null;
    const slot = h('div', { class: 'min-h-16' });
    if (tab === 'login') {
      const code = codeField('Código de recuperación');
      codeInput = code.input;
      fields.push(code.field);
    } else {
      const local = marksToClaim();
      if (local.length > 0) {
        claimBox = h('input', { id: 'claim', type: 'checkbox', class: 'size-5', checked: true });
        fields.push(
          h('label', { for: 'claim', class: 'flex items-center gap-2 text-sm' }, claimBox, `Sumar mis ${local.length === 1 ? 'marca' : `${local.length} marcas`} de este dispositivo a mis récords personales`),
        );
      }
      fields.push(slot);
      void rankedConfig().then(async (config) => {
        if (disposed || !config?.siteKey) {
          error.textContent = ACCOUNT_ERRORS['not-configured']!;
          return;
        }
        const mounted = await mountTurnstile(slot, config.siteKey, 'account').catch(() => null);
        if (disposed || !slot.isConnected) return mounted?.remove();
        widget = mounted;
        if (!widget) error.textContent = 'No pudimos cargar la verificación. Revisa tu conexión.';
      });
    }

    const form = h(
      'form',
      {
        class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6',
        novalidate: true,
        onsubmit: async (event: Event) => {
          event.preventDefault();
          error.textContent = '';
          submit.disabled = true;
          try {
            if (tab === 'login') {
              const res = await login(handleInput.value, codeInput?.value ?? '');
              if (disposed) return;
              if (res.ok) return showSignedIn(res.body.handle);
              error.textContent = ACCOUNT_ERRORS[res.body.error ?? ''] ?? 'No pudimos entrar. Inténtalo de nuevo.';
              return;
            }
            if (!widget) {
              error.textContent = ACCOUNT_ERRORS['turnstile-failed']!;
              return;
            }
            const token = await widget.token();
            const res = await createAccount(handleInput.value, token, claimBox?.checked ?? false);
            widget.spend();
            if (res.ok) return showNewAccount(res.body.handle, res.body.recoveryCode, res.body.claimed);
            error.textContent = ACCOUNT_ERRORS[res.body.error ?? ''] ?? 'No pudimos crear la cuenta. Inténtalo de nuevo.';
          } finally {
            submit.disabled = false;
          }
        },
      },
      notice ? noticeBox(notice) : null,
      fields,
      error,
      submit,
    );

    main.replaceChildren(
      h(
        'div',
        { class: 'flex flex-col gap-2' },
        h('h1', { class: 'font-display text-3xl font-bold' }, 'Tu cuenta'),
        h('p', { class: 'text-muted' }, 'Sin contraseña: eliges un identificador y te damos un código de recuperación. Con cuenta, tus marcas pueden entrar al ranking público.'),
      ),
      h('div', { role: 'tablist', class: 'grid grid-cols-2 gap-1 rounded-[14px] bg-sand p-1' }, tabs),
      form,
      h('p', { class: 'text-sm text-muted' }, 'Sin cuenta también puedes jugar: tus marcas quedan en este dispositivo. ', formatLocalSummary()),
    );
  }

  return cleanup;
}

function formatLocalSummary(): string {
  const marks = marksToClaim();
  if (marks.length === 0) return '';
  return `Tienes ${marks.length === 1 ? '1 marca guardada' : `${marks.length} marcas guardadas`}: ${marks.map((m) => `${BOARD_LABELS[m.board]} ${formatMark(m)}`).join(' · ')}.`;
}
