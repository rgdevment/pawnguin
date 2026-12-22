import type { AnticheatMove } from '../anticheat/contract';

// An accepted move: its compact code, its server time and the client's own clock when it sent one.
export type LogEntry = [code: string, at: number, clientTime?: number];

export function parseLog(text: string): LogEntry[] {
  return JSON.parse(text) as LogEntry[];
}

// When several sockets close together, one may save its moves after later ones: time puts them back in order.
export function mergeLog(saved: readonly LogEntry[], buffered: readonly LogEntry[]): LogEntry[] {
  return [...saved, ...buffered].sort((a, b) => a[1] - b[1]);
}

export function toAnticheatMove(move: unknown, serverTime: number, clientTime: number | undefined | null): AnticheatMove {
  const entry: AnticheatMove = { move, serverTime };
  if (clientTime !== undefined && clientTime !== null) entry.clientTime = clientTime;
  return entry;
}
