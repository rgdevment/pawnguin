import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finalMatch, knockoutOver, knockoutPlacements } from '../src/shared/competition/knockout';
import { racePlacements, raceStandings } from '../src/shared/competition/race';
import { teamStandings, type Team, type TeamId } from '../src/shared/competition/teams';
import type { PublicState, RejectReason } from '../src/shared/protocol';
import { act, bracket, resignGame, room, seatsOf, type Cup } from './competition-games';
import { rejected, reviewsStored } from './duel-games';
import { wait, type Client } from './helpers';
import { PACE_MS, Rig, lastState, play, quit, squareBoard, startAttempt } from './rig';
import { squareSolution } from './solvers';

let rig: Rig;

beforeAll(async () => {
  rig = await new Rig().start();
});

afterAll(async () => {
  await rig?.stop();
});

const newRoom = (size: number) => room(rig.room.origin, rig.open, size);

async function say(sender: Client, msg: unknown, observers: readonly Client[], match: (s: PublicState) => boolean = () => true): Promise<PublicState> {
  const state = await act(sender, msg, observers, match);
  await wait(PACE_MS);
  return state;
}

async function refused(c: Client, msg: unknown, reason: RejectReason): Promise<void> {
  await rejected(c, msg, reason);
  await wait(PACE_MS);
}

const inTeam = (s: PublicState, id: string): TeamId | null => s.teams?.find((t) => t.members.includes(id))?.id ?? null;

const setTeams = (host: Client, count: number, all: readonly Client[]) =>
  say(host, { t: 'teams', count }, all, (s) => (s.teams?.length ?? 0) === count);

const choose = (c: Client, team: TeamId | null, all: readonly Client[]) =>
  say(c, { t: 'team', team }, all, (s) => inTeam(s, c.playerId) === team);

const open = (host: Client, game: 'chess' | 'magic-square', all: readonly Client[]) =>
  say(host, { t: 'compete', game }, all, (s) => s.game === game && s.competition !== null);

function rosters(state: PublicState, teams: readonly Team[] | null | undefined): Record<string, string[]> {
  const name = (id: string) => state.players.find((p) => p.id === id)!.name;
  return Object.fromEntries((teams ?? []).map((t) => [t.id.replace('team-', ''), t.members.map(name).sort()]));
}

const closed = (s: PublicState): boolean => s.competition?.format === 'race' && s.competition.closed;

async function goOffline(c: Client, watcher: Client): Promise<void> {
  const gone = watcher.nextState((s) => s.players.some((p) => p.id === c.playerId && !p.online));
  await c.close();
  await gone;
}

async function refusesTeamChanges(host: Client, other: Client): Promise<void> {
  await refused(host, { t: 'teams', count: 3 }, 'game-in-progress');
  await refused(host, { t: 'teams', count: 0 }, 'game-in-progress');
  await refused(host, { t: 'deal' }, 'game-in-progress');
  await refused(other, { t: 'team', team: 'team-blue' }, 'game-in-progress');
}

async function threeAndOne(): Promise<Cup> {
  const made = await newRoom(4);
  const [a, b, c] = made.players as [Client, Client, Client, Client];
  await setTeams(a, 2, made.players);
  for (const p of [a, b, c]) await choose(p, 'team-red', made.players);
  return made;
}

describe('teams in the room', () => {
  it('turns away whoever may not touch them, and a competition with a single team', async () => {
    const { players } = await newRoom(2);
    const [a, b] = players as [Client, Client];
    await refused(a, { t: 'deal' }, 'no-team');
    await refused(b, { t: 'team', team: 'team-red' }, 'no-team');
    await setTeams(a, 2, players);
    await refused(b, { t: 'teams', count: 3 }, 'not-host');
    await refused(b, { t: 'teams', count: 0 }, 'not-host');
    await refused(b, { t: 'deal' }, 'not-host');
    await refused(b, { t: 'team', team: 'team-orange' }, 'no-team');

    await choose(a, 'team-red', players);
    const before = await choose(b, 'team-red', players);
    await refused(a, { t: 'compete', game: 'magic-square' }, 'too-few-teams');
    await refused(a, { t: 'compete', game: 'chess' }, 'too-few-teams');
    await a.sync();
    const after = lastState(a);
    expect(after).toMatchObject({ game: before.game, competition: null, board: before.board });
    expect(after.teams).toEqual(before.teams);

    expect((await setTeams(a, 0, players)).teams).toBeNull();
    await refused(a, { t: 'team', team: 'team-red' }, 'no-team');

    const solo = await rig.join(await rig.create('solo'), 'Ann');
    for (const msg of [{ t: 'teams', count: 2 }, { t: 'team', team: 'team-red' }, { t: 'deal' }, { t: 'compete', game: 'magic-square' }]) {
      await refused(solo, msg, 'bad-move');
    }
  });

  it('races with the line-up it opened with', async () => {
    const { code, players } = await threeAndOne();
    const [a, b, c, d] = players as [Client, Client, Client, Client];
    const line = { red: ['P0', 'P1', 'P2'], blue: ['P3'] };

    const opened = await open(a, 'magic-square', players);
    expect(rosters(opened, opened.competition!.teams)).toEqual(line);
    expect(rosters(opened, opened.teams)).toEqual(line);
    expect([...(opened.competition as { entrants: string[] }).entrants].sort()).toEqual(players.map((p) => p.playerId).sort());
    await refusesTeamChanges(a, b);

    const board = squareBoard(await startAttempt(a));
    await startAttempt(b);
    await startAttempt(d);
    await goOffline(c, a);
    const late = await rig.join(code, 'Late');
    await refused(late, { t: 'start' }, 'not-in-competition');

    const solution = squareSolution(board.cells, board.fixed);
    const fill = (cells: number[]) => cells.filter((cell) => !board.fixed.includes(cell)).map((cell) => ({ cell, value: solution[cell]! }));
    await play(d, fill([0, 1, 2]));
    await quit(d);
    await play(a, fill(solution.map((_, i) => i)));
    const end = await act(b, { t: 'quit' }, [a, b, d, late], closed);

    expect(rosters(end, end.competition!.teams)).toEqual(line);
    expect(end.competition!.teams).toEqual(opened.competition!.teams);
    const places = racePlacements(raceStandings('magic-square', end.trial!.attempts));
    // 4 competitors: P0 is 1st (4), P3 2nd (3), P1 3rd (2) and P2 never ran (0).
    expect(teamStandings(end.competition!.teams!, places)).toEqual([
      { id: 'team-blue', place: 1, points: 3, average: 3, members: [{ id: d.playerId, place: 2, points: 3 }] },
      {
        id: 'team-red',
        place: 2,
        points: 6,
        average: 2,
        members: [
          { id: a.playerId, place: 1, points: 4 },
          { id: b.playerId, place: 3, points: 2 },
          { id: c.playerId, place: null, points: 0 },
        ],
      },
    ]);
    const online = [a, b, d, late];
    expect((await choose(b, 'team-blue', online)).competition!.teams).toEqual(opened.competition!.teams);
    const dealt = await say(a, { t: 'deal' }, online, (s) => inTeam(s, c.playerId) === null);
    expect(dealt.competition!.teams).toEqual(opened.competition!.teams);
  });

  it('keeps the line-up through a knockout, a withdrawal and its end', async () => {
    const { players } = await threeAndOne();
    const [a, b, , d] = players as [Client, Client, Client, Client];
    const opened = await open(a, 'chess', players);
    const line = opened.competition!.teams;
    expect(rosters(opened, line)).toEqual({ red: ['P0', 'P1', 'P2'], blue: ['P3'] });
    await refusesTeamChanges(a, b);

    const semi = bracket(opened).matches[0]!.players.includes(d.playerId) ? 0 : 1;
    const loser = seatsOf(players, semi).find((p) => p !== d)!;
    const recorded = await resignGame(players, semi, loser);
    expect(recorded.competition!.teams).toEqual(line);
    await refusesTeamChanges(a, b);

    const [quitter, finalist] = seatsOf(players, 1 - semi);
    const left = await act(quitter, { t: 'withdraw' }, players, (s) => bracket(s).matches[1 - semi]!.winner !== null);
    expect(knockoutOver(bracket(left))).toBe(false);
    expect(left.competition!.teams).toEqual(line);

    const end = await resignGame(players, finalMatch(bracket(left)), finalist);
    expect(knockoutOver(bracket(end))).toBe(true);
    expect(end.competition!.teams).toEqual(line);
    // 4 competitors: P3 wins (4) and red takes 2nd, 3rd and 4th (3 + 2 + 1).
    expect(teamStandings(end.competition!.teams!, knockoutPlacements(bracket(end)))).toEqual([
      { id: 'team-blue', place: 1, points: 4, average: 4, members: [{ id: d.playerId, place: 1, points: 4 }] },
      {
        id: 'team-red',
        place: 2,
        points: 6,
        average: 2,
        members: [
          { id: finalist.playerId, place: 2, points: 3 },
          { id: loser.playerId, place: 3, points: 2 },
          { id: quitter.playerId, place: 4, points: 1 },
        ],
      },
    ]);
    expect((await choose(b, 'team-blue', players)).competition!.teams).toEqual(line);
    expect((await setTeams(a, 3, players)).competition!.teams).toEqual(line);
  });

  it('writes a row only for what changes', async () => {
    const teamed = await newRoom(3);
    const loose = await newRoom(3);
    const { code, players } = teamed;
    const [a, b, c] = players as [Client, Client, Client];
    const spent = async (work: () => Promise<unknown>, at = code): Promise<number> => {
      const before = await rig.writes(at);
      await work();
      return (await rig.writes(at)) - before;
    };
    const run = async (made: Cup): Promise<void> => {
      for (const p of made.players) {
        await say(p, { t: 'start' }, made.players, (s) => s.trial!.attempts.some((x) => x.playerId === p.playerId));
        await say(p, { t: 'quit' }, made.players, (s) => s.trial!.attempts.some((x) => x.playerId === p.playerId && x.status === 'quit'));
      }
      await reviewsStored(rig.room.origin, made.code, made.players.length);
    };
    const rows: Record<string, number> = {};

    rows['rejected without teams'] = await spent(async () => {
      await refused(a, { t: 'deal' }, 'no-team');
      await refused(b, { t: 'team', team: 'team-red' }, 'no-team');
    });
    rows['activate'] = await spent(() => setTeams(a, 2, players));
    rows['same count'] = await spent(() => setTeams(a, 2, players));
    rows['join'] = await spent(() => choose(b, 'team-red', players));
    rows['join the same team'] = await spent(() => choose(b, 'team-red', players));
    rows['leave'] = await spent(() => choose(b, null, players));
    rows['leave again'] = await spent(() => choose(b, null, players));
    let dealt: PublicState | undefined;
    rows['deal to three'] = await spent(async () => {
      dealt = await say(a, { t: 'deal' }, players, (s) => s.teams!.every((t) => t.members.length > 0));
    });
    expect(dealt!.teams!.map((t) => t.members.length)).toEqual([2, 1]);

    for (const p of players) await choose(p, 'team-red', players);
    rows['rejected with teams'] = await spent(async () => {
      await refused(b, { t: 'teams', count: 3 }, 'not-host');
      await refused(b, { t: 'deal' }, 'not-host');
      await refused(b, { t: 'team', team: 'team-orange' }, 'no-team');
      await refused(a, { t: 'compete', game: 'magic-square' }, 'too-few-teams');
    });

    await choose(b, 'team-blue', players);
    rows['open, all had chosen'] = await spent(() => open(a, 'magic-square', players));
    rows['rejected in a race'] = await spent(() => refusesTeamChanges(a, b));
    const plain = loose.players[0]!;
    rows['open without teams'] = await spent(() => open(plain, 'magic-square', loose.players), loose.code);
    const withTeams = await spent(() => run(teamed));
    const without = await spent(() => run(loose), loose.code);
    expect(closed(lastState(a))).toBe(true);
    rows['result over a race without teams'] = withTeams - without;

    const round = lastState(a).trial!.round;
    rows['compete again'] = await spent(() => say(a, { t: 'compete', game: 'magic-square' }, players, (s) => s.trial!.round > round));
    await say(a, { t: 'close' }, players, (s) => s.competition === null);
    await choose(c, null, players);
    rows['open, one placed'] = await spent(() => open(a, 'magic-square', players));

    console.info(`rows written by teams: ${JSON.stringify(rows)}`);
    expect(rows).toEqual({
      'rejected without teams': 0,
      activate: 1,
      'same count': 0,
      join: 1,
      'join the same team': 0,
      leave: 1,
      'leave again': 0,
      'deal to three': 1,
      'rejected with teams': 0,
      'open, all had chosen': 1,
      'rejected in a race': 0,
      'open without teams': 1,
      'result over a race without teams': 0,
      'compete again': 1,
      'open, one placed': 2,
    });
  });

  it('loses nothing to a restart', async () => {
    const lobby = await newRoom(2);
    const [l0, l1] = lobby.players as [Client, Client];
    await setTeams(l0, 3, lobby.players);
    await choose(l0, 'team-red', lobby.players);
    await choose(l1, 'team-orange', lobby.players);

    const runners = await newRoom(2);
    const [r0, r1] = runners.players as [Client, Client];
    await setTeams(r0, 2, runners.players);
    await choose(r0, 'team-red', runners.players);
    await choose(r1, 'team-blue', runners.players);
    await open(r0, 'magic-square', runners.players);
    await startAttempt(r0);

    const cup = await threeAndOne();
    const opened = await open(cup.players[0]!, 'chess', cup.players);
    await resignGame(cup.players, 0, seatsOf(cup.players, 0)[0]);

    const rooms = [lobby, runners, cup];
    await Promise.all(rooms.map(({ players }) => players[0]!.sync()));
    const before = rooms.map(({ players }) => lastState(players[0]!));
    await Promise.all(rig.open.map((x) => x.close()));
    await rig.restartRoom();
    const back = async ({ code, players }: Cup): Promise<Client[]> => {
      const again: Client[] = [];
      for (const [i, old] of players.entries()) again.push(await rig.join(code, `P${i}`, old.token));
      return again;
    };

    const idle = await back(lobby);
    expect(lastState(idle[0]!).teams).toEqual(before[0]!.teams);
    expect(rosters(lastState(idle[0]!), lastState(idle[0]!).teams)).toEqual({ red: ['P0'], blue: [], orange: ['P1'] });

    const racing = await back(runners);
    const running = lastState(racing[0]!);
    expect(running.competition).toEqual(before[1]!.competition);
    expect(rosters(running, running.competition!.teams)).toEqual({ red: ['P0'], blue: ['P1'] });
    expect(running.trial!.attempts.map((x) => x.status)).toEqual(['playing']);
    const late = await rig.join(runners.code, 'Late');
    await refused(late, { t: 'start' }, 'not-in-competition');
    await refused(racing[0]!, { t: 'deal' }, 'game-in-progress');
    await startAttempt(racing[1]!);

    const playing = await back(cup);
    const resumed = lastState(playing[0]!);
    expect(resumed.competition!.teams).toEqual(opened.competition!.teams);
    expect(bracket(resumed).matches[0]).toEqual(bracket(before[2]!).matches[0]);
    expect(knockoutOver(bracket(resumed))).toBe(false);
    await refused(playing[0]!, { t: 'deal' }, 'game-in-progress');
  }, 40_000);
});
