import type { RankedGame } from '../shared/boards';
import { api, rankedConfig } from './account';
import { h } from './dom';
import { mountTurnstile, type TurnstileWidget } from './turnstile';

export type TicketOutcome = { ticket: string } | { error: 'no-account' | 'not-configured' | 'cancelled' | 'failed' };

export function clientSignals(trigger: Event): { webdriver: boolean; trustedClick: boolean } {
  return { webdriver: navigator.webdriver === true, trustedClick: trigger.isTrusted };
}

export async function requestRankedTicket(game: RankedGame, trigger: Event): Promise<TicketOutcome> {
  const signals = clientSignals(trigger);
  const config = await rankedConfig();
  if (!config?.siteKey) return { error: 'not-configured' };

  const slot = h('div', { class: 'min-h-16' });
  const cancel = h('button', { type: 'button', class: 'min-h-11 rounded-xl px-4 font-semibold text-muted' }, 'Jugar sin ranking');
  const dialog = h(
    'dialog',
    { class: 'm-auto w-[min(26rem,calc(100%-2rem))] rounded-3xl bg-white p-5 text-ink backdrop:bg-ink/40' },
    h('h2', { class: 'font-display text-xl font-bold' }, 'Antes de tu intento con ranking'),
    h('p', { class: 'mt-1 mb-3 text-sm text-muted' }, 'Confirma que eres tú quien juega. Ninguna IA juega ni te ayuda: todo lo haces tú.'),
    slot,
    h('div', { class: 'mt-3 flex justify-end' }, cancel),
  );
  const cancelled = new Promise<null>((resolve) => {
    cancel.addEventListener('click', () => resolve(null), { once: true });
    dialog.addEventListener('cancel', () => resolve(null), { once: true });
  });
  document.body.append(dialog);
  dialog.showModal();
  let widget: TurnstileWidget | null = null;
  try {
    widget = await Promise.race([mountTurnstile(slot, config.siteKey, 'ranked'), cancelled]);
    const turnstile = widget ? await Promise.race([widget.token(), cancelled]) : null;
    if (!turnstile) return { error: 'cancelled' };
    const res = await api<{ ticket: string }>('/api/ranked/ticket', { method: 'POST', body: { game, turnstile, signals } });
    if (res.ok) return { ticket: res.body.ticket };
    return { error: res.status === 401 ? 'no-account' : 'failed' };
  } catch {
    return { error: 'failed' };
  } finally {
    widget?.remove();
    dialog.close();
    dialog.remove();
  }
}
