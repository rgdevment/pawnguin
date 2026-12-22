import type { AnticheatMove } from '../anticheat/contract';

// An accepted move: its compact code, its server time and the client's own clock when it sent one.
export type LogEntry = [code: string, at: number, clientTime?: number];

export function parseLog(text: string): LogEntry[] {
  return JSON.parse(text) as LogEntry[];
}

export function toAnticheatMove(move: unknown, serverTime: number, clientTime: number | undefined | null): AnticheatMove {
  const entry: AnticheatMove = { move, serverTime };
  if (clientTime !== undefined && clientTime !== null) entry.clientTime = clientTime;
  return entry;
}
