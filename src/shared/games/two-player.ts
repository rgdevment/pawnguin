export type Seat = 0 | 1;

export type TwoPlayerOutcome<Reason extends string> =
  | { kind: 'win'; seat: Seat; reason: Reason }
  | { kind: 'draw'; reason: Reason };

export type PlayerResultKind = 'win' | 'loss' | 'draw';

export interface PlayerResult {
  playerId: string;
  seat: Seat;
  result: PlayerResultKind;
  reason: string;
  timeMs: number;
}

export function otherSeat(seat: Seat): Seat {
  return seat === 0 ? 1 : 0;
}

export function resultOf(outcome: TwoPlayerOutcome<string>, seat: Seat): PlayerResultKind {
  if (outcome.kind === 'draw') return 'draw';
  return outcome.seat === seat ? 'win' : 'loss';
}

// Each seat's own clock: the time from the previous accepted move (or the start) to each of its moves.
export function thinkingTimes(startedAt: number, moveTimes: readonly number[], first: Seat = 0): [number, number] {
  const spent: [number, number] = [0, 0];
  let previous = startedAt;
  moveTimes.forEach((at, i) => {
    const seat = i % 2 === 0 ? first : otherSeat(first);
    spent[seat] += Math.max(0, at - previous);
    previous = Math.max(previous, at);
  });
  return spent;
}

export function playerResults(
  outcome: TwoPlayerOutcome<string>,
  players: readonly [string, string],
  timesMs: readonly [number, number],
): [PlayerResult, PlayerResult] {
  const one = (seat: Seat): PlayerResult => ({
    playerId: players[seat],
    seat,
    result: resultOf(outcome, seat),
    reason: outcome.reason,
    timeMs: timesMs[seat],
  });
  return [one(0), one(1)];
}

const FILES = 'abcdefgh';

export function squareName(index: number): string {
  return `${FILES[index % 8]}${Math.floor(index / 8) + 1}`;
}

export function parseSquare(text: string): number | null {
  if (text.length !== 2) return null;
  const file = FILES.indexOf(text[0]!.toLowerCase());
  const rank = text.charCodeAt(1) - 49;
  return file < 0 || rank < 0 || rank > 7 ? null : rank * 8 + file;
}
