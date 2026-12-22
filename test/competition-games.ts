import type { KnockoutState } from '../src/shared/competition/knockout';
import type { GameId, PublicState } from '../src/shared/protocol';
import { DUEL_PACE_MS, FOOLS_MATE } from './duel-games';
import { Client, createRoom, wait } from './helpers';
import { lastState } from './rig';

export interface Cup {
  code: string;
  players: Client[];
}

export function bracket(state: PublicState): KnockoutState {
  if (state.competition?.format !== 'knockout') throw new Error(`no knockout in ${JSON.stringify(state.competition)}`);
  return state.competition.state;
}

/** Sends `msg` and resolves once every observer has a state that matches, with the first one's. */
export async function act(sender: Client, msg: unknown, observers: readonly Client[], match: (s: PublicState) => boolean): Promise<PublicState> {
  const seen = observers.map((c) => c.nextState(match));
  sender.send(msg);
  return (await Promise.all(seen))[0]!;
}

export async function room(origin: string, open: Client[], size: number): Promise<Cup> {
  const code = await createRoom(origin);
  const players: Client[] = [];
  for (let i = 0; i < size; i++) players.push(await Client.join(origin, code, `P${i}`));
  open.push(...players);
  return { code, players };
}

export async function cup(origin: string, open: Client[], size: number, game: GameId = 'chess'): Promise<Cup> {
  const made = await room(origin, open, size);
  await act(made.players[0]!, { t: 'compete', game }, made.players, (s) => s.competition !== null);
  return made;
}

/** Both players of a ready match, the one who moves first ahead. */
export function seatsOf(players: readonly Client[], match: number): [Client, Client] {
  const byId = (id: string | null) => players.find((c) => c.playerId === id)!;
  const one = byId(bracket(lastState(players[0]!)).matches[match]!.players[0]);
  return lastState(one).duel!.players.map(byId) as [Client, Client];
}

/** Moves that do not end the game. */
export async function plies(players: readonly Client[], match: number, codes: readonly string[], from = 0): Promise<void> {
  const seats = seatsOf(players, match);
  for (const [i, move] of codes.entries()) {
    const ply = from + i;
    await act(seats[ply % 2]!, { t: 'move', move }, seats, (s) => s.duel?.plies === ply + 1);
    await wait(DUEL_PACE_MS);
  }
}

// A player may be sent straight to their next table, so the end of a game is read from the bracket.
export async function finishGame(players: readonly Client[], match: number, sender: Client, msg: unknown): Promise<PublicState> {
  const played = bracket(lastState(players[0]!)).matches[match]!.games.length;
  return act(sender, msg, players, (s) => s.competition?.format === 'knockout' && bracket(s).matches[match]!.games.length === played + 1);
}

export async function resignGame(players: readonly Client[], match: number, loser: Client): Promise<PublicState> {
  await plies(players, match, ['e2e4']);
  return finishGame(players, match, loser, { t: 'quit' });
}

/** The shortest real game: whoever moves second mates. */
export async function mateGame(players: readonly Client[], match: number): Promise<PublicState> {
  const [, second] = seatsOf(players, match);
  await plies(players, match, FOOLS_MATE.slice(0, 3));
  return finishGame(players, match, second, { t: 'move', move: FOOLS_MATE[3] });
}
