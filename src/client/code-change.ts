import { checkSession, confirmCodeChange, startCodeChange } from './account';
import { ACCOUNT_ERRORS, SESSION_CLOSED, codeField, noticeBox, recoveryCodeCard } from './account-ui';
import { h } from './dom';
import { primaryClass, secondaryClass } from './ui';

export interface CodeChangeExits {
  isDisposed(): boolean;
  onSignedIn(handle: string, notice?: string): void;
  onSignedOut(notice: string): void;
}

const NOT_SIGNED_IN = 'La sesión de este dispositivo ya no está abierta. Si el código de tu cuenta cambió, entra con el nuevo.';
const LOST_ANSWER = 'No supimos si el cambio llegó. Inténtalo de nuevo y conserva los dos códigos, este y el anterior, hasta que se confirme.';
const STILL_UNSURE = 'Tu sesión sigue abierta, pero no supimos si el código cambió. Conserva los dos: solo uno vale.';

export function renderCodeChange(main: HTMLElement, handle: string, exits: CodeChangeExits): void {
  const error = h('p', { class: 'min-h-5 text-sm text-accent', role: 'alert' });
  const { field, input } = codeField('Tu código actual');
  const submit = h('button', { type: 'submit', class: primaryClass }, 'Darme un código nuevo');
  const onsubmit = async (event: Event) => {
    event.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    const res = await startCodeChange(input.value);
    if (exits.isDisposed() || !submit.isConnected) return;
    submit.disabled = false;
    if (res.ok) return showNextCode(main, handle, exits, res.body.recoveryCode, res.body.proof);
    if (res.body.error === 'no-account') return exits.onSignedOut(NOT_SIGNED_IN);
    error.textContent = ACCOUNT_ERRORS[res.body.error ?? ''] ?? 'No pudimos darte un código nuevo. Inténtalo de nuevo.';
  };
  main.replaceChildren(
    h('h1', { class: 'font-display text-3xl font-bold' }, 'Cambiar el código'),
    h(
      'form',
      { class: 'flex flex-col gap-3 rounded-3xl bg-paper p-4 sm:p-6', novalidate: true, onsubmit },
      h('p', {}, 'Úsalo si alguien más tiene tu código o si dejaste tu cuenta abierta en un dispositivo que ya no usas.'),
      noticeBox('Te daremos un código nuevo. Cuando confirmes que lo guardaste, el actual deja de servir y se cierra la sesión en todos tus otros dispositivos. En este sigues dentro.'),
      field,
      error,
      submit,
      h('button', { type: 'button', class: secondaryClass, onclick: () => exits.onSignedIn(handle) }, 'Volver sin cambiar nada'),
    ),
  );
}

function showNextCode(main: HTMLElement, handle: string, exits: CodeChangeExits, code: string, proof: string): void {
  let tried = false;
  let unsure = false;
  let refusal: string | undefined;
  const error = h('p', { class: 'min-h-5 text-sm text-accent', role: 'alert' });
  const confirm = h('button', { type: 'button', class: primaryClass }, 'Ya lo guardé, cambiar el código');
  const back = h('button', { type: 'button', class: secondaryClass }, 'Volver sin cambiar nada');

  confirm.addEventListener('click', async () => {
    error.textContent = '';
    confirm.disabled = back.disabled = true;
    const res = await confirmCodeChange(proof);
    if (exits.isDisposed()) return;
    if (res.ok) return exits.onSignedIn(res.body.handle, 'Tu código cambió y cerramos la sesión en tus otros dispositivos. El anterior ya no sirve.');
    const reason = res.body.error ?? '';
    tried = true;
    back.textContent = 'Volver';
    if (reason === 'code-changed') {
      refusal = ACCOUNT_ERRORS[reason];
      return leave();
    }
    unsure ||= !(reason in ACCOUNT_ERRORS);
    back.disabled = false;
    confirm.disabled = ['code-change-expired', 'no-account'].includes(reason);
    error.textContent = ACCOUNT_ERRORS[reason] ?? LOST_ANSWER;
    if (unsure && reason in ACCOUNT_ERRORS) error.textContent += ' Conserva los dos códigos, este y el anterior.';
  });

  // After an attempt this device may be in or out, and only the server knows.
  async function leave(): Promise<void> {
    if (!tried) return exits.onSignedIn(handle);
    const couldConfirm = !confirm.disabled && !refusal;
    confirm.disabled = back.disabled = true;
    const session = await checkSession();
    if (exits.isDisposed()) return;
    if (session.ok && session.body.handle) return exits.onSignedIn(session.body.handle, refusal ?? (unsure ? STILL_UNSURE : undefined));
    if (session.ok) return exits.onSignedOut(refusal ?? (session.body.closed ? SESSION_CLOSED : NOT_SIGNED_IN));
    back.disabled = false;
    confirm.disabled = !couldConfirm;
    error.textContent = `${refusal ?? 'Conserva los dos códigos, este y el anterior.'} No pudimos comprobar tu sesión: revisa tu conexión y vuelve a intentarlo.`;
  }
  back.addEventListener('click', leave);

  recoveryCodeCard(
    main,
    'Tu código nuevo',
    'Guárdalo ahora, porque no lo volveremos a mostrar, y no borres el anterior hasta que se confirme el cambio.',
    code,
    noticeBox(
      h('strong', {}, 'Al confirmar, tu código anterior deja de servir y se cierra la sesión en tus otros dispositivos.'),
      ' Hasta entonces solo vale el anterior.',
    ),
    error,
    confirm,
    back,
  );
}
