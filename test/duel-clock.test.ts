import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnticheatRequest } from '../src/anticheat/contract';
import type { PublicDuel } from '../src/shared/protocol';
import { assertDuelPair } from './contract';
import { duelState, duelTable, playDuel, rejected, reviewsStored, type Table } from './duel-games';
import { wait, type Client } from './helpers';
import { Rig, lastState } from './rig';

// Long enough for a room restart to fit inside it, short enough to wait out.
const CLOCK_MS = 4000;

let rig: Rig;

beforeAll(async () => {
  rig = await new Rig({ duelClockMs: CLOCK_MS }).start();
});

afterAll(async () => {
  await rig?.stop();
});

const table = () => duelTable(rig.room.origin, 'chess', rig.open);
const pastDeadline = () => wait(CLOCK_MS + 300);

async function requestsOf({ code, players }: Table): Promise<[AnticheatRequest, AnticheatRequest]> {
  const requests = await rig.requestsFor(code, 2);
  return players.map((c) => requests.find((r) => r.playerId === c.playerId)!) as [AnticheatRequest, AnticheatRequest];
}

async function leave(players: Client[], watcher: Client): Promise<void> {
  const offline = watcher.nextState((s) => s.players.filter((p) => players.some((c) => c.playerId === p.id)).every((p) => !p.online));
  for (const c of players) await c.close();
  await offline;
}

function expectFlagged(duel: PublicDuel, loser: 0 | 1, plies: number): void {
  expect(duel).toMatchObject({ plies, outcome: { kind: 'win', seat: loser === 0 ? 1 : 0, reason: 'time' } });
  // Ending exactly at the deadline charges the loser the whole clock and not a millisecond more.
  expect(duel.results![loser]!.timeMs).toBe(CLOCK_MS);
  expect(duel.clock.leftMs[loser]).toBe(0);
  expect(duel.clock.running).toBe(false);
}

describe('flag fall', () => {
  it('ignores an early flag and ends the game at the deadline once someone claims it', async () => {
    const t = await table();
    const [a, b] = t.players;
    const opened = await playDuel(t, ['e2e4']);
    expect(opened.clock).toMatchObject({ limitMs: CLOCK_MS, running: true });
    a.send({ t: 'flag' });
    b.send({ t: 'flag' });
    await a.sync();
    await b.sync();
    expect(lastState(a).duel!.outcome).toBeNull();

    await pastDeadline();
    const end = await duelState(a, { t: 'flag' }, (d) => d.outcome !== null);
    expectFlagged(end, 1, 1);
    expect(end.results![0]!.timeMs).toBe(0);
    await rejected(b, { t: 'move', move: 'e7e5' }, 'game-over');

    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
    expect(ra.result).toEqual({ won: true, timeMs: 0 });
    expect(rb).toMatchObject({ moves: [], result: { won: false, timeMs: 0 } });
    await reviewsStored(rig.room.origin, t.code, 2);
  });

  it('counts a move sent after the deadline as a loss on time', async () => {
    const t = await table();
    const [a, b] = t.players;
    await playDuel(t, ['e2e4', 'e7e5']);
    await pastDeadline();
    const ended = b.nextState((s) => s.duel?.outcome != null);
    await rejected(a, { t: 'move', move: 'g1f3' }, 'game-over');
    expectFlagged((await ended).duel!, 0, 2);
  });

  it('settles a game both players walked away from when one comes back', async () => {
    const t = await table();
    const [a, b] = t.players;
    await playDuel(t, ['e2e4', 'e7e5', 'g1f3']);
    const watcher = await rig.join(t.code, 'Watcher');
    await leave([a, b], watcher);
    await watcher.close();
    await pastDeadline();

    const back = await rig.join(t.code, 'Bob', b.token);
    expectFlagged(lastState(back).duel!, 1, 3);
    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
    expect(ra.moves).toHaveLength(2);
    expect(rb.moves).toHaveLength(1);
    await reviewsStored(rig.room.origin, t.code, 2);
  });
});

describe('a room restart', () => {
  it('goes back to the last saved move and gives the downtime back to the player to move', async () => {
    const t = await table();
    const [a, b] = t.players;
    await playDuel(t, ['e2e4', 'e7e5', 'g1f3']);

    await rig.restartRoom();
    await pastDeadline();
    const back = await rig.join(t.code, 'Bob', b.token);
    const duel = lastState(back).duel!;
    // Only the first move had reached storage; the other two were lost with the sockets.
    expect(duel).toMatchObject({ plies: 1, recent: ['e4'], outcome: null, clock: { running: true } });
    expect(duel.clock.leftMs[1]).toBeGreaterThan(CLOCK_MS - 1500);

    const first = await rig.join(t.code, 'Ann', a.token);
    const resumed: Table = { code: t.code, players: [first, back] };
    expect((await playDuel(resumed, ['c7c5', 'g1f3'], 1)).plies).toBe(3);
    const end = await duelState(first, { t: 'quit' }, (d) => d.outcome !== null);
    expect(end.outcome).toMatchObject({ reason: 'resign' });
    const [ra, rb] = await requestsOf(resumed);
    assertDuelPair(ra, rb);
    expect(rb.moves.map((m) => m.move)).toEqual([{ ply: 1, move: 'c7c5' }]);
  }, 40_000);

  it('keeps the clock running when both players had already left', async () => {
    const t = await table();
    const [a, b] = t.players;
    await playDuel(t, ['e2e4', 'e7e5', 'g1f3']);
    const watcher = await rig.join(t.code, 'Watcher');
    await leave([a, b], watcher);
    await watcher.close();

    await rig.restartRoom();
    await pastDeadline();
    const back = await rig.join(t.code, 'Ann', a.token);
    expectFlagged(lastState(back).duel!, 1, 3);
    const [ra, rb] = await requestsOf(t);
    assertDuelPair(ra, rb);
  }, 40_000);
});
