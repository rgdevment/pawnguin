import { RANKED_BOARDS, isBetter, isBoardKey, type BoardKey, type Mark } from '../shared/boards';

const MARKS_KEY = 'pawnguin:marks';

export interface LocalMark extends Mark {
  at: number;
}

type LocalMarks = Partial<Record<BoardKey, LocalMark>>;

export function localMarks(): LocalMarks {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(MARKS_KEY) ?? '{}');
    if (typeof parsed !== 'object' || parsed === null) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([board]) => isBoardKey(board))) as LocalMarks;
  } catch {
    return {};
  }
}

export function saveLocalMark(board: BoardKey, mark: Mark): boolean {
  const marks = localMarks();
  if (!isBetter(mark, marks[board])) return false;
  marks[board] = { ...mark, at: Date.now() };
  return write(marks);
}

export function restoreLocalMark(board: BoardKey, previous: LocalMark | undefined): void {
  const marks = localMarks();
  if (previous) marks[board] = previous;
  else delete marks[board];
  write(marks);
}

function write(marks: LocalMarks): boolean {
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify(marks));
    return true;
  } catch {
    return false;
  }
}

export function marksToClaim(): (LocalMark & { board: BoardKey })[] {
  const marks = localMarks();
  return RANKED_BOARDS.flatMap((board) => (marks[board] ? [{ board, ...marks[board] }] : []));
}
