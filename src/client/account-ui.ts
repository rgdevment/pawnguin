import { h } from './dom';
import { fieldClass, secondaryClass } from './ui';

export const ACCOUNT_ERRORS: Record<string, string> = {
  'bad-handle': 'Usa de 3 a 20 letras minúsculas, números o guion bajo.',
  'handle-taken': 'Ese identificador ya existe. Prueba con otro.',
  'turnstile-failed': 'No pudimos confirmar que eres tú. Inténtalo de nuevo.',
  'bad-credentials': 'El identificador o el código no coinciden.',
  'bad-code': 'Ese no es tu código actual.',
  'rate-limited': 'Demasiados intentos. Espera un minuto.',
  'not-configured': 'Las cuentas aún no están disponibles en este sitio.',
  'no-account': 'La sesión de este dispositivo se cerró o cambió. Vuelve para ver cómo quedó.',
  'code-change-expired': 'Pasaron más de 10 minutos y este cambio ya no se puede confirmar. Vuelve y pide otro código.',
  'code-changed': 'El código nuevo que te dimos aquí no quedó activo: el de tu cuenta ya se cambió desde otro lugar. Vale el que guardaste allí.',
};

export const SESSION_CLOSED = 'La sesión de este dispositivo se cerró porque el código de tu cuenta cambió. Entra con el código nuevo.';

export function noticeBox(...content: (HTMLElement | string)[]): HTMLElement {
  return h('p', { class: 'rounded-xl bg-[#fff4dc] p-3 text-sm', role: 'status' }, content);
}

export function codeField(label: string): { field: HTMLElement; input: HTMLInputElement } {
  const input = h('input', { id: 'code', class: `${fieldClass} font-mono uppercase`, autocomplete: 'off', placeholder: 'ABCD-EFGH-…' });
  return { field: h('div', { class: 'flex flex-col gap-1.5' }, h('label', { for: 'code', class: 'text-sm text-muted' }, label), input), input };
}

export function recoveryCodeCard(main: HTMLElement, title: string, lead: string, code: string, ...rest: (HTMLElement | null)[]): void {
  const copy = h('button', { type: 'button', class: secondaryClass }, 'Copiar el código');
  copy.addEventListener('click', () => {
    void navigator.clipboard?.writeText(code).then(() => (copy.textContent = 'Copiado'));
  });
  main.replaceChildren(
    h('h1', { class: 'font-display text-3xl font-bold wrap-anywhere' }, title),
    h(
      'div',
      { class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6' },
      h('p', { class: 'font-semibold' }, lead),
      h('p', { class: 'rounded-xl bg-white p-3 text-center font-mono text-lg font-bold tracking-wider break-all select-all', 'data-testid': 'recovery-code' }, code),
      copy,
      rest,
    ),
  );
}
