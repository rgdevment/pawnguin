import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnticheatRequest } from '../src/anticheat/contract';
import { stateFromFen } from '../src/shared/games/chess';
import {
  DUEL_CLOCK_MS,
  applyDuelMove,
  duelClock,
  newDuel,
  replayDuel,
  timeoutOutcome,
  type DuelBoard,
} from '../src/shared/games/duels';
import { mergeLog, type LogEntry } from '../src/server/move-log';
import { GAME_IDS, parseClientMessage } from '../src/shared/protocol';
import { assertDuelPair } from './contract';
import {
  FOOLS_MATE,
  duelState,
  duelTable,
  legalCodes,
  playCodes,
  playDuel,
  rejected,
  reviewsStored,
  shortCheckersWin,
  type Table,
} from './duel-games';
import { wait, type Client } from './helpers';
import { Rig, lastState } from './rig';

const CHECKERS_GAME = shortCheckersWin();
const CAPTURE_PLY = CHECKERS_GAME.findIndex((code) => code.includes('x'));

describe('duel rules', () => {
  it('lists both games for two among the game ids', () => {
    expect(GAME_IDS).toEqual(['knight-tour', 'magic-square', 'checkers', 'chess', 'three-in-a-row']);
    expect(DUEL_CLOCK_MS).toEqual({ checkers: 300_000, chess: 600_000 });
  });

  it('parses draw and flag, dropping extra fields', () => {
    expect(parseClientMessage('{"t":"draw","seat":0}')).toEqual({ t: 'draw' });
    expect(parseClientMessage('{"t":"flag","at":1}')).toEqual({ t: 'flag' });
  });

  it('records codes and notes, and rejects with the reason of the game', () => {
    const mate = playCodes('chess', FOOLS_MATE);
    expect(mate.notes).toEqual(['f3', 'e5', 'g4', 'Dh4#']);
    expect(mate.board.state.outcome).toEqual({ kind: 'win', seat: 1, reason: 'checkmate' });
    expect(applyDuelMove(mate, 0, 'a2a3')).toEqual({ ok: false, reason: 'game-over' });
    expect(applyDuelMove(newDuel('chess'), 1, 'e7e5')).toEqual({ ok: false, reason: 'not-your-turn' });
    expect(applyDuelMove(newDuel('chess'), 0, { nope: 1 })).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyDuelMove(newDuel('checkers'), 0, 'e2e4')).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyDuelMove(newDuel('chess'), 0, { from: 'E2', to: 'E4' })).toMatchObject({ ok: true, code: 'e2e4' });

    const before = playCodes('checkers', CHECKERS_GAME.slice(0, CAPTURE_PLY));
    const piece = before.board.state.turn === 0 ? 'a1-b2' : 'h8-g7';
    expect(applyDuelMove(before, before.board.state.turn, piece)).toEqual({ ok: false, reason: 'must-capture' });
  });

  it('replays to the same position and stops at the first illegal move', () => {
    expect(replayDuel('checkers', CHECKERS_GAME)).toEqual(playCodes('checkers', CHECKERS_GAME));
    expect(replayDuel('chess', ['e2e4', 'e2e4', 'e7e5'])).toEqual(playCodes('chess', ['e2e4']));
  });

  it('runs the clock of the seat to move from the first move', () => {
    const timing = { startedAt: 1000, limitMs: 60_000, credit: [0, 0] as const, moveTimes: [1000, 4000, 9000] };
    expect(duelClock(timing, 12_000)).toEqual({ spentMs: [5000, 6000], leftMs: [55_000, 54_000], deadline: 66_000 });
    expect(duelClock(timing, 66_000).leftMs).toEqual([55_000, 0]);
    expect(duelClock(timing, 99_000).leftMs).toEqual([55_000, 0]);
    expect(duelClock({ ...timing, moveTimes: [1000] }, 1000)).toEqual({ spentMs: [0, 0], leftMs: [60_000, 60_000], deadline: 61_000 });
  });

  it('gives credited time back to its seat and moves the deadline with it', () => {
    const timing = { startedAt: 1000, limitMs: 60_000, credit: [1000, 2000] as const, moveTimes: [1000, 4000, 9000] };
    expect(duelClock(timing, 12_000)).toEqual({ spentMs: [4000, 4000], leftMs: [56_000, 56_000], deadline: 68_000 });
  });

  it('puts saved and buffered moves back in time order without touching the inputs', () => {
    const saved: LogEntry[] = [['e2e4', 10], ['g1f3', 30, 29], ['f1c4', 50]];
    const buffered: LogEntry[] = [['e7e5', 20, 19], ['b8c6', 40]];
    expect(mergeLog(saved, buffered)).toEqual([['e2e4', 10], ['e7e5', 20, 19], ['g1f3', 30, 29], ['b8c6', 40], ['f1c4', 50]]);
    expect(saved).toHaveLength(3);
    expect(buffered).toHaveLength(2);
    expect(mergeLog([], buffered)).toEqual(buffered);
  });

  it('loses on time, except in chess against a bare king', () => {
    expect(timeoutOutcome(newDuel('chess').board)).toEqual({ kind: 'win', seat: 1, reason: 'time' });
    expect(timeoutOutcome(newDuel('checkers').board)).toEqual({ kind: 'win', seat: 1, reason: 'time' });
    const at = (fen: string): DuelBoard => ({ game: 'chess', state: stateFromFen(fen)! });
    expect(timeoutOutcome(at('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'))).toEqual({ kind: 'draw', reason: 'time' });
    expect(timeoutOutcome(at('4k3/8/8/8/8/8/4P3/4K3 b - - 0 1'))).toEqual({ kind: 'win', seat: 0, reason: 'time' });
    expect(timeoutOutcome(at('4k3/4p3/8/8/8/8/4P3/4K3 w - - 0 1'))).toEqual({ kind: 'win', seat: 1, reason: 'time' });
  });
});

let rig: Rig;

beforeAll(async () => {
  rig = await new Rig().start();
});

afterAll(async () => {
  await rig?.stop();
});

const table = (game: 'chess' | 'checkers') => duelTable(rig.room.origin, game, rig.open);

async function requestsOf({ code, players }: Table): Promise<[AnticheatRequest, AnticheatRequest]> {
  const requests = await rig.requestsFor(code, 2);
  return players.map((c) => requests.find((r) => r.playerId === c.playerId)!) as [AnticheatRequest, AnticheatRequest];
}

describe('games for two in a room', () => {
  it('plays chess to checkmate, shows it to a watcher and opens the next round', async () => {
    const t = await table('chess');
    const [a, b] = t.players;
    expect(lastState(a).duel).toMatchObject({
      players: [a.playerId, b.playerId],
      plies: 0,
      clock: { limitMs: 600_000, leftMs: [600_000, 600_000], running: false },
      outcome: null,
      results: null,
    });
    const w = await rig.join(t.code, 'Watcher');

    const clientTime = Date.now() - 40;
    const opened = await duelState(a, { t: 'move', move: FOOLS_MATE[0], clientTime }, (d) => d.plies === 1);
    expect(opened.clock).toMatchObject({ running: true, leftMs: [600_000, expect.any(Number)] });
    await wait(150);
    const end = await playDuel(t, FOOLS_MATE.slice(1), 1);

    expect(end.outcome).toEqual({ kind: 'win', seat: 1, reason: 'checkmate' });
    expect(end.clock.running).toBe(false);
    expect(end.recent).toEqual(['f3', 'e5', 'g4', 'Dh4#']);
    expect(end.results).toEqual([
      { playerId: a.playerId, seat: 0, result: 'loss', reason: 'checkmate', timeMs: 600_000 - end.clock.leftMs[0] },
      { playerId: b.playerId, seat: 1, result: 'win', reason: 'checkmate', timeMs: 600_000 - end.clock.leftMs[1] },
    ]);
    await w.sync();
    expect(lastState(w).duel).toEqual(end);

    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
    expect(ra.result).toMatchObject({ won: false });
    expect(rb.result).toMatchObject({ won: true });
    expect(ra.moves.map((m) => m.move)).toEqual([{ ply: 0, move: 'f2f3' }, { ply: 2, move: 'g2g4' }]);
    expect(rb.moves.map((m) => m.move)).toEqual([{ ply: 1, move: 'e7e5' }, { ply: 3, move: 'd8h4' }]);
    expect(ra.moves[0]!.clientTime).toBe(clientTime);
    expect(rb.moves.every((m) => !('clientTime' in m))).toBe(true);
    await reviewsStored(rig.room.origin, t.code, 2);

    await rejected(a, { t: 'move', move: 'a2a3' }, 'game-over');
    await rejected(a, { t: 'draw' }, 'game-over');
    await rejected(b, { t: 'quit' }, 'game-over');
    const next = await duelState(b, { t: 'reset' }, (d) => d.outcome === null);
    expect(next).toMatchObject({ round: end.round + 1, plies: 0, board: { game: 'chess' }, clock: { running: false } });
  });

  it('plays checkers to a winner and enforces the compulsory capture', async () => {
    const t = await table('checkers');
    expect(lastState(t.players[0]).duel!.clock).toEqual({ limitMs: 300_000, leftMs: [300_000, 300_000], running: false });
    await playDuel(t, CHECKERS_GAME.slice(0, CAPTURE_PLY));
    const piece = CAPTURE_PLY % 2 === 0 ? 'a1-b2' : 'h8-g7';
    await rejected(t.players[CAPTURE_PLY % 2]!, { t: 'move', move: piece }, 'must-capture');
    const end = await playDuel(t, CHECKERS_GAME.slice(CAPTURE_PLY), CAPTURE_PLY);

    const expected = playCodes('checkers', CHECKERS_GAME);
    const winner = (CHECKERS_GAME.length - 1) % 2;
    expect(end.plies).toBe(CHECKERS_GAME.length);
    expect(end.board.state).toMatchObject({ board: expected.board.state.board });
    expect(end.outcome).toMatchObject({ kind: 'win', seat: winner });
    expect(end.recent).toEqual(expected.notes.slice(-6));
    expect(end.results!.map((r) => r.result)).toEqual(winner === 0 ? ['win', 'loss'] : ['loss', 'win']);
    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
    expect(ra.moves.length + rb.moves.length).toBe(CHECKERS_GAME.length);
  });

  it('lets a draw offer stand until the rival moves, and ends the game when accepted', async () => {
    const t = await table('chess');
    const [a, b] = t.players;
    await playDuel(t, ['e2e4']);

    // Offered by the player to move: it survives that move and lapses with the rival's.
    expect((await duelState(b, { t: 'draw' }, (d) => d.drawOffer !== null)).drawOffer).toBe(1);
    expect((await playDuel(t, ['e7e5'], 1)).drawOffer).toBe(1);
    expect((await duelState(b, { t: 'draw' }, () => true)).outcome).toBeNull();
    expect((await playDuel(t, ['g1f3'], 2)).drawOffer).toBeNull();

    // Offered while waiting: it lapses with the rival's next move, and accepting late is a new offer.
    expect((await duelState(a, { t: 'draw' }, (d) => d.drawOffer !== null)).drawOffer).toBe(0);
    expect((await playDuel(t, ['b8c6'], 3)).drawOffer).toBeNull();
    const fresh = await duelState(b, { t: 'draw' }, (d) => d.drawOffer !== null);
    expect(fresh).toMatchObject({ drawOffer: 1, outcome: null });

    const end = await duelState(a, { t: 'draw' }, (d) => d.outcome !== null);
    expect(end).toMatchObject({ outcome: { kind: 'draw', reason: 'agreement' }, drawOffer: null, plies: 4 });
    expect(end.results!.map((r) => r.result)).toEqual(['draw', 'draw']);
    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
    for (const r of [ra, rb]) expect(r.result).toMatchObject({ won: false, draw: true });
  });

  for (const seat of [0, 1] as const) {
    it(`gives the game to the rival when seat ${seat} resigns`, async () => {
      const t = await table('chess');
      await playDuel(t, ['e2e4']);
      const end = await duelState(t.players[seat]!, { t: 'quit' }, (d) => d.outcome !== null);
      expect(end.outcome).toEqual({ kind: 'win', seat: seat === 0 ? 1 : 0, reason: 'resign' });
      const [ra, rb] = await requestsOf(t);
      assertDuelPair(ra, rb);
      expect([ra.result.won, rb.result.won]).toEqual([seat === 1, seat === 0]);
      expect(rb.moves).toEqual([]);
      expect(rb.result.timeMs).toBe(0);
    });
  }

  it('locks the seats and the game while it runs, and rejects what is out of place', async () => {
    const t = await table('chess');
    const [a, b] = t.players;
    const w = await rig.join(t.code, 'Watcher');
    await rejected(a, { t: 'draw' }, 'not-started');
    await rejected(b, { t: 'quit' }, 'not-started');
    await rejected(w, { t: 'move', move: 'e2e4' }, 'not-seated');
    await rejected(b, { t: 'move', move: 'e7e5' }, 'not-your-turn');

    const gone = a.nextState((s) => s.seats[1] === null);
    b.send({ t: 'stand' });
    await gone;
    await rejected(a, { t: 'move', move: 'e2e4' }, 'waiting-for-players');
    const back = a.nextState((s) => s.seats[1] === b.playerId);
    b.send({ t: 'sit' });
    await back;

    await playDuel(t, ['e2e4']);
    await rejected(w, { t: 'sit' }, 'game-in-progress');
    await rejected(a, { t: 'stand' }, 'game-in-progress');
    await rejected(b, { t: 'stand' }, 'game-in-progress');
    await rejected(a, { t: 'pick', game: 'checkers' }, 'game-in-progress');
    await rejected(a, { t: 'pick', game: 'three-in-a-row' }, 'game-in-progress');
    await rejected(a, { t: 'reset' }, 'game-in-progress');
    await rejected(b, { t: 'reset' }, 'game-in-progress');
    // A watcher has nothing to stand up from or to reset, and only the host picks.
    await rejected(w, { t: 'stand' }, 'not-seated');
    await rejected(w, { t: 'reset' }, 'not-seated');
    await rejected(w, { t: 'pick', game: 'checkers' }, 'not-host');
    await rejected(w, { t: 'draw' }, 'not-seated');
    await rejected(w, { t: 'quit' }, 'not-seated');
    await rejected(a, { t: 'move', move: 'd2d4' }, 'not-your-turn');
    await rejected(b, { t: 'move', move: 'e7e4' }, 'bad-move');
    const again = await duelState(a, { t: 'sit' }, () => true);
    expect(again).toMatchObject({ players: [a.playerId, b.playerId], plies: 1, outcome: null });
  });

  it('keeps the board and the clocks across a reload, and shows a late watcher everything', async () => {
    const t = await table('chess');
    const [a, b] = t.players;
    const before = await playDuel(t, FOOLS_MATE.slice(0, 3));
    await wait(300);

    const offline = b.nextState((s) => s.players.find((p) => p.id === a.playerId)?.online === false);
    await a.close();
    await offline;
    const again = await rig.join(t.code, 'Ann', a.token);
    expect(again.playerId).toBe(a.playerId);
    const after = lastState(again).duel!;
    expect(after).toMatchObject({ players: before.players, plies: 3, recent: before.recent, board: before.board, outcome: null });
    expect(after.clock.leftMs[0]).toBe(before.clock.leftMs[0]);
    expect(after.clock.leftMs[1]).toBeLessThanOrEqual(before.clock.leftMs[1] - 300);
    expect(legalCodes(playCodes('chess', FOOLS_MATE.slice(0, 3)))).toContain('d8h4');

    const w = await rig.join(t.code, 'Watcher');
    expect(lastState(w).duel).toMatchObject({ plies: 3, players: before.players, recent: before.recent, board: before.board });
    const seen = w.nextState((s) => s.duel?.outcome != null);
    const end = await playDuel({ code: t.code, players: [again, b] }, FOOLS_MATE.slice(3), 3);
    expect((await seen).duel).toEqual(end);
    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
  });
});

// Five moves: the first is saved at once, the other four wait in both players' sockets.
const OPENING = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4'];

const offline = (watcher: Client, gone: Client[]) =>
  watcher.nextState((s) => gone.every((c) => s.players.find((p) => p.id === c.playerId)?.online === false));

describe('players leaving around a game for two', () => {
  it('does not start a game while a seated player is offline', async () => {
    const t = await table('chess');
    const [a, b] = t.players;
    const gone = offline(a, [b]);
    await b.close();
    await gone;
    const rows = await rig.writes(t.code);
    await rejected(a, { t: 'move', move: 'e2e4' }, 'waiting-for-players');
    expect(await rig.writes(t.code)).toBe(rows);
    const w = await rig.join(t.code, 'Watcher');
    expect(lastState(w).duel).toMatchObject({ players: [a.playerId, b.playerId], plies: 0, clock: { running: false } });

    const back = await rig.join(t.code, 'Bob', b.token);
    expect((await playDuel({ code: t.code, players: [a, back] }, ['e2e4'])).clock.running).toBe(true);
  });

  it('writes nothing when a watcher leaves mid-game', async () => {
    const t = await table('chess');
    const [a] = t.players;
    await playDuel(t, OPENING);
    const w = await rig.join(t.code, 'Watcher');
    const rows = await rig.writes(t.code);
    const gone = offline(a, [w]);
    await w.close();
    expect((await gone).duel!.plies).toBe(OPENING.length);
    expect(await rig.writes(t.code)).toBe(rows);
  });

  it('keeps every ply and both clocks when both players leave at once', async () => {
    const t = await table('chess');
    const [a, b] = t.players;
    const before = await playDuel(t, OPENING);
    const w = await rig.join(t.code, 'Watcher');
    const gone = offline(w, [a, b]);
    await Promise.all([a.close(), b.close()]);
    await gone;

    const ann = await rig.join(t.code, 'Ann', a.token);
    const bob = await rig.join(t.code, 'Bob', b.token);
    const after = lastState(bob).duel!;
    expect(after).toMatchObject({ plies: OPENING.length, recent: before.recent, board: before.board, outcome: null });
    // White is not to move, so its clock must not have changed at all.
    expect(after.clock.leftMs[0]).toBe(before.clock.leftMs[0]);
    expect(after.clock.leftMs[1]).toBeLessThanOrEqual(before.clock.leftMs[1]);
    expect(after.clock.leftMs[1]).toBeGreaterThan(before.clock.leftMs[1] - 5000);

    const resumed: Table = { code: t.code, players: [ann, bob] };
    await duelState(ann, { t: 'quit' }, (d) => d.outcome !== null);
    const [ra, rb] = await requestsOf(resumed);
    assertDuelPair(ra, rb);
    expect([ra.moves.length, rb.moves.length]).toEqual([3, 2]);
  });

  // The order in which the room sees the close and the message is not fixed, so both sends are tried more than once.
  for (const [i, closeFirst] of [true, false, true, false].entries()) {
    it(`keeps a leaving player's moves when the rival resigns at the same moment (run ${i + 1})`, async () => {
      const t = await table('chess');
      const [a, b] = t.players;
      await playDuel(t, OPENING);
      const ended = b.nextState((s) => s.duel?.outcome != null);
      let closed: Promise<void>;
      if (closeFirst) {
        closed = a.close();
        b.send({ t: 'quit' });
      } else {
        b.send({ t: 'quit' });
        closed = a.close();
      }
      const end = (await ended).duel!;
      await closed;
      expect(end).toMatchObject({ plies: OPENING.length, outcome: { kind: 'win', seat: 0, reason: 'resign' } });
      const [ra, rb] = await requestsOf(t);
      assertDuelPair(ra, rb);
      expect([ra.moves.length, rb.moves.length]).toEqual([3, 2]);
    });
  }
});
