import { applyDuelMove, newDuel, type DuelGameId, type DuelPosition } from '../src/shared/games/duels';
import { formatMove as formatCheckers, legalMoves as checkersMoves } from '../src/shared/games/checkers';
import { formatMove as formatChess, legalMoves as chessMoves } from '../src/shared/games/chess';
import type { PublicDuel, RejectReason } from '../src/shared/protocol';
import { Client, createRoom, wait } from './helpers';

export const FOOLS_MATE = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
// Two players alternate, so each socket stays under its 5 messages per second.
export const DUEL_PACE_MS = 115;

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function legalCodes({ board }: DuelPosition): string[] {
  return board.game === 'checkers'
    ? checkersMoves(board.state.board, board.state.turn).map(formatCheckers)
    : chessMoves(board.state).map(formatChess);
}

export function playCodes(game: DuelGameId, codes: readonly string[]): DuelPosition {
  return codes.reduce((position, code) => {
    const verdict = applyDuelMove(position, position.board.state.turn, code);
    if (!verdict.ok) throw new Error(`${code}: ${verdict.reason}`);
    return verdict.position;
  }, newDuel(game));
}

function randomGame(game: DuelGameId, seed: number, maxPlies: number): { codes: string[]; position: DuelPosition } {
  const random = seeded(seed);
  const codes: string[] = [];
  let position = newDuel(game);
  while (codes.length < maxPlies && !position.board.state.outcome) {
    const legal = legalCodes(position);
    const code = legal[Math.floor(random() * legal.length)]!;
    const verdict = applyDuelMove(position, position.board.state.turn, code);
    if (!verdict.ok) throw new Error(`${code}: ${verdict.reason}`);
    codes.push(code);
    position = verdict.position;
  }
  return { codes, position };
}

/** The shortest decisive checkers game among a fixed set of seeded self-plays. */
export function shortCheckersWin(): string[] {
  let best: string[] | null = null;
  for (let seed = 1; seed <= 200; seed++) {
    const { codes, position } = randomGame('checkers', seed, best?.length ?? 300);
    if (position.board.state.outcome?.kind === 'win' && (!best || codes.length < best.length)) best = codes;
  }
  if (!best) throw new Error('no decisive game');
  return best;
}

export function openChessGame(plies: number): string[] {
  for (let seed = 1; seed <= 200; seed++) {
    const { codes, position } = randomGame('chess', seed, plies);
    if (codes.length === plies && !position.board.state.outcome) return codes;
  }
  throw new Error('every game ended early');
}

export interface Table {
  code: string;
  players: [Client, Client];
}

export async function duelTable(origin: string, game: DuelGameId, open: Client[]): Promise<Table> {
  const code = await createRoom(origin);
  const join = async (name: string) => {
    const c = await Client.join(origin, code, name);
    open.push(c);
    return c;
  };
  const a = await join('Ann');
  const b = await join('Bob');
  const picked = a.nextState((s) => s.game === game);
  a.send({ t: 'pick', game });
  await picked;
  const first = a.nextState((s) => s.seats[0] === a.playerId);
  a.send({ t: 'sit' });
  await first;
  const second = Promise.all([a, b].map((c) => c.nextState((s) => s.seats[1] === b.playerId)));
  b.send({ t: 'sit' });
  await second;
  return { code, players: [a, b] };
}

export async function duelState(c: Client, msg: unknown, match: (d: PublicDuel) => boolean): Promise<PublicDuel> {
  const next = c.nextState((s) => s.duel !== null && match(s.duel));
  c.send(msg);
  return (await next).duel!;
}

/** Plays `codes` from ply `from`, each by the player whose turn it is, and returns the last state. */
export async function playDuel({ players }: Table, codes: readonly string[], from = 0): Promise<PublicDuel> {
  let duel: PublicDuel | null = null;
  for (const [i, move] of codes.entries()) {
    const ply = from + i;
    const seen = players.map((c) => c.nextState((s) => s.duel?.plies === ply + 1));
    players[ply % 2]!.send({ t: 'move', move });
    const [state] = await Promise.all(seen);
    duel = state!.duel!;
    await wait(DUEL_PACE_MS);
  }
  if (!duel) throw new Error('no moves to play');
  return duel;
}

export async function rejected(c: Client, msg: unknown, reason: RejectReason): Promise<void> {
  const next = c.next((m) => m.t === 'rejected');
  c.send(msg);
  const got = await next;
  if (got.t !== 'rejected' || got.reason !== reason) throw new Error(`expected ${reason}, got ${JSON.stringify(got)}`);
}

export async function reviewsStored(origin: string, code: string, n: number, timeoutMs = 8000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const res = await fetch(`${origin}/api/rooms/${code}/reviews`);
    const got = ((await res.json()) as unknown[]).length;
    if (got >= n) return;
    if (Date.now() > end) throw new Error(`only ${got} of ${n} reviews stored`);
    await wait(50);
  }
}
