import { BOARD_LABELS } from '../shared/boards';
import { createAccount, currentHandle, logout, rankedConfig, recoverAccount } from './account';
import { h, header } from './dom';
import { marksToClaim } from './local-marks';
import { mountTurnstile, type TurnstileWidget } from './turnstile';
import { fieldClass, formatMark, primaryClass, secondaryClass } from './ui';

type Tab = 'create' | 'recover';

const ERRORS: Record<string, string> = {
  'bad-handle': 'Usa de 3 a 20 letras minúsculas, números o guion bajo.',
  'handle-taken': 'Ese identificador ya existe. Prueba con otro.',
  'turnstile-failed': 'No pudimos confirmar que eres tú. Inténtalo de nuevo.',
  'bad-credentials': 'El identificador o el código no coinciden.',
  'rate-limited': 'Demasiados intentos. Espera un minuto.',
  'not-configured': 'Las cuentas aún no están disponibles en este sitio.',
};

export function renderAccount(root: HTMLElement, go: (path: string) => void): () => void {
  let widget: TurnstileWidget | null = null;
  let disposed = false;
  const main = h('main', { class: 'mx-auto flex max-w-md flex-col gap-5 px-4 py-6 sm:py-12' });
  root.replaceChildren(header(), main);

  const cleanup = () => {
    disposed = true;
    widget?.remove();
  };

  void currentHandle().then((handle) => {
    if (disposed) return;
    if (handle) showSignedIn(handle);
    else showForms('create');
  });

  function showSignedIn(handle: string): void {
    main.replaceChildren(
      h('h1', { class: 'font-display text-3xl font-bold' }, 'Tu cuenta'),
      h(
        'div',
        { class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6' },
        h('p', {}, 'Entraste como ', h('strong', {}, `@${handle}`), '.'),
        h('p', { class: 'text-sm text-muted' }, 'Para entrar en otro dispositivo usa tu identificador y tu código de recuperación.'),
        h('a', { href: '/records', class: primaryClass }, 'Mis récords'),
        h('a', { href: '/ranking', class: secondaryClass }, 'Ver el ranking'),
        h(
          'button',
          {
            type: 'button',
            class: secondaryClass,
            onclick: async () => {
              await logout();
              showForms('recover');
            },
          },
          'Salir de este dispositivo',
        ),
      ),
    );
  }

  function showRecoveryCode(handle: string, code: string, claimed: string[]): void {
    widget?.remove();
    widget = null;
    const copy = h('button', { type: 'button', class: secondaryClass }, 'Copiar el código');
    copy.addEventListener('click', () => {
      void navigator.clipboard?.writeText(code).then(() => (copy.textContent = 'Copiado'));
    });
    main.replaceChildren(
      h('h1', { class: 'font-display text-3xl font-bold' }, `Listo, @${handle}`),
      h(
        'div',
        { class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6' },
        h('p', { class: 'font-semibold' }, 'Este es tu código de recuperación. Guárdalo ahora: no lo volveremos a mostrar.'),
        h('p', { class: 'rounded-xl bg-white p-3 text-center font-mono text-lg font-bold tracking-wider break-all select-all', 'data-testid': 'recovery-code' }, code),
        h('p', { class: 'text-sm text-muted' }, 'Con tu identificador y este código entras desde cualquier dispositivo. Sin él no podemos recuperar tu cuenta.'),
        claimed.length > 0
          ? h('p', { class: 'text-sm' }, `Sumamos tus marcas de este dispositivo: ${claimed.map((b) => BOARD_LABELS[b as keyof typeof BOARD_LABELS] ?? b).join(', ')}.`)
          : null,
        copy,
        h('button', { type: 'button', class: primaryClass, onclick: () => go('/ranking') }, 'Ya lo guardé'),
      ),
    );
  }

  function showForms(tab: Tab): void {
    widget?.remove();
    widget = null;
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
    const tabs = (['create', 'recover'] as const).map((value) =>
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
    if (tab === 'recover') {
      codeInput = h('input', { id: 'code', class: `${fieldClass} font-mono uppercase`, autocomplete: 'off', placeholder: 'ABCD-EFGH-…' });
      fields.push(h('div', { class: 'flex flex-col gap-1.5' }, h('label', { for: 'code', class: 'text-sm text-muted' }, 'Código de recuperación'), codeInput));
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
          error.textContent = ERRORS['not-configured']!;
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
            if (tab === 'recover') {
              const res = await recoverAccount(handleInput.value, codeInput?.value ?? '');
              if (res.ok) return showSignedIn(res.body.handle);
              error.textContent = ERRORS[res.body.error ?? ''] ?? 'No pudimos entrar. Inténtalo de nuevo.';
              return;
            }
            if (!widget) {
              error.textContent = ERRORS['turnstile-failed']!;
              return;
            }
            const token = await widget.token();
            const res = await createAccount(handleInput.value, token, claimBox?.checked ?? false);
            widget.spend();
            if (res.ok) return showRecoveryCode(res.body.handle, res.body.recoveryCode, res.body.claimed);
            error.textContent = ERRORS[res.body.error ?? ''] ?? 'No pudimos crear la cuenta. Inténtalo de nuevo.';
          } finally {
            submit.disabled = false;
          }
        },
      },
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
