import type { PublicState } from '../../shared/protocol';
import { h } from '../dom';
import { colorOf } from './types';

// Whoever takes a place or a line in the bracket: a player today, a team later.
export interface Competitor {
  id: string;
  name: string;
  color: string;
  online: boolean;
  mine: boolean;
}

export type Lookup = (id: string) => Competitor;

export function playersLookup(state: PublicState, me: string): Lookup {
  const byId = new Map(
    state.players.map((p): [string, Competitor] => [p.id, { id: p.id, name: p.name, color: colorOf(state, p.id), online: p.online, mine: p.id === me }]),
  );
  return (id) => byId.get(id) ?? { id, name: 'Alguien', color: '#5a5f6b', online: false, mine: false };
}

export function shownName({ name, mine }: Competitor): string {
  return mine ? `${name} (tú)` : name;
}

export function placeText(place: number | null): string {
  return place === null ? '—' : `${place}.º`;
}

export function countText(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function avatar({ name, color }: Competitor, className: string): HTMLElement {
  const el = h('span', { class: `flex flex-none items-center justify-center rounded-full font-semibold text-white ${className}`, 'aria-hidden': 'true' }, Array.from(name)[0]?.toUpperCase() ?? '?');
  el.style.background = color;
  return el;
}
