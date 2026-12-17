import type { ClientMessage, PublicState } from '../../shared/protocol';

export interface ViewContext {
  send(message: ClientMessage): boolean;
  toast(text: string): void;
  serverNow(): number;
}

export interface GameView {
  el: HTMLElement;
  render(state: PublicState, me: string): void;
  tick?(): void;
}

export const AVATAR_COLORS = ['#c8352a', '#2f6fb3', '#a85a12', '#2f7a5a', '#7a4fb0', '#5a5f6b'];

export function colorOf(state: PublicState, playerId: string): string {
  const index = state.players.findIndex((p) => p.id === playerId);
  return AVATAR_COLORS[Math.max(0, index) % AVATAR_COLORS.length] ?? '#5a5f6b';
}

export function nameOf(state: PublicState, playerId: string | null | undefined): string {
  return state.players.find((p) => p.id === playerId)?.name ?? 'Alguien';
}

export const secondaryClass =
  'min-h-11 rounded-xl border border-line bg-white px-4 font-semibold text-ink disabled:opacity-50';
export const primaryClass =
  'flex min-h-12 items-center justify-center rounded-xl bg-accent px-5 font-semibold text-white disabled:opacity-60';
export const darkClass =
  'flex min-h-12 items-center justify-center rounded-xl bg-ink px-5 font-semibold text-white disabled:opacity-50';
