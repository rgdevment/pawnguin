import type { Mark, Outcome, RejectReason } from '../../shared/protocol';

export interface BoardState {
  cells: (Mark | null)[];
  turn: Mark;
  outcome: Outcome | null;
}

export interface Move {
  cell: number;
}

export type RulesVerdict = { ok: true; state: BoardState } | { ok: false; reason: RejectReason };

export const GAME_ID = 'three-in-a-row';
export const SEATS = 2;

const LINES: readonly (readonly number[])[] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function initialBoard(): BoardState {
  return { cells: Array<Mark | null>(9).fill(null), turn: 0, outcome: null };
}

export function parseMove(raw: unknown): Move | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const cell = (raw as Record<string, unknown>)['cell'];
  return Number.isInteger(cell) && (cell as number) >= 0 && (cell as number) < 9 ? { cell: cell as number } : null;
}

export function applyMove(state: BoardState, seat: number, move: Move): RulesVerdict {
  if (state.outcome) return { ok: false, reason: 'game-over' };
  if (seat !== state.turn) return { ok: false, reason: 'not-your-turn' };
  if (state.cells[move.cell] !== null) return { ok: false, reason: 'occupied' };

  const cells = state.cells.slice();
  cells[move.cell] = state.turn;
  const next: BoardState = { cells, turn: state.turn === 0 ? 1 : 0, outcome: null };
  next.outcome = outcomeOf(cells);
  return { ok: true, state: next };
}

export function outcomeOf(cells: readonly (Mark | null)[]): Outcome | null {
  for (const line of LINES) {
    const [a, b, c] = line as [number, number, number];
    const mark = cells[a];
    if (mark !== null && mark !== undefined && mark === cells[b] && mark === cells[c]) {
      return { kind: 'win', seat: mark, line };
    }
  }
  return cells.every((cell) => cell !== null) ? { kind: 'draw' } : null;
}
