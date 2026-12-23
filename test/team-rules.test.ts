import { describe, expect, it } from 'vitest';
import { currentTeams, podiumModel, teamResultModel } from '../src/client/views/competition-result';
import type { Lookup } from '../src/client/views/competitors';
import { TEAM_LOOKS, inTeamColors } from '../src/client/views/teams';
import { competitionOpen, mayRace, openCompetition, publicCompetition, type Competition } from '../src/server/competition';
import { changeTeams, drawLineUp, keepPlaced, knownTeams, type Sender, type TeamsMessage } from '../src/server/teams';
import { createKnockout, knockoutOver, readyMatches, recordGame, type KnockoutState } from '../src/shared/competition/knockout';
import { TEAM_IDS, type Team, type TeamId } from '../src/shared/competition/teams';
import { DUEL_GAME_IDS } from '../src/shared/games/duels';
import { KNIGHT_TOUR_ID } from '../src/shared/games/knight-tour';
import { playerResults } from '../src/shared/games/two-player';
import { parseClientMessage, type GameId, type PublicAttempt, type PublicCompetition, type PublicState } from '../src/shared/protocol';

const [RED, BLUE, ORANGE, , , GRAY] = TEAM_IDS;
const DUEL = DUEL_GAME_IDS[0]!;

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

const team = (id: TeamId, ...members: string[]): Team => ({ id, members });
const teams = (...list: Team[]): Team[] => freeze(list);
const membersOf = (list: readonly Team[]) => list.flatMap((t) => t.members).sort();

function finished(entrants: string[]): KnockoutState {
  let state = createKnockout(entrants, 0)!;
  for (let round = 1; !knockoutOver(state); round++) {
    const id = readyMatches(state)[0]!;
    const seated = state.matches[id]!.players as [string, string];
    state = recordGame(state, id, round, playerResults({ kind: 'win', seat: 0, reason: 'x' }, seated, [0, 0]), 0);
  }
  return state;
}

describe('parseClientMessage for teams', () => {
  const parse = (data: unknown) => parseClientMessage(JSON.stringify(data));

  it.each([0, 2, 6])('accepts %i teams', (count) => {
    expect(parse({ t: 'teams', count, extra: 1 })).toStrictEqual({ t: 'teams', count });
  });

  it.each([1, 7, -1, 2.5, '3', undefined, null])('rejects the count %j', (count) => {
    expect(parse({ t: 'teams', count })).toBeNull();
  });

  it.each(['NaN', '1e999'])('rejects the raw count %s', (count) => {
    expect(parseClientMessage(`{"t":"teams","count":${count}}`)).toBeNull();
  });

  it.each([...TEAM_IDS, null])('accepts the team %j', (id) => {
    expect(parse({ t: 'team', team: id, extra: 1 })).toStrictEqual({ t: 'team', team: id });
  });

  it.each(['team-pink', '', undefined, 0])('rejects the team %j', (id) => {
    expect(parse({ t: 'team', team: id })).toBeNull();
  });

  it('accepts deal', () => {
    expect(parse({ t: 'deal', count: 3 })).toStrictEqual({ t: 'deal' });
  });
});

describe('changeTeams', () => {
  const sender = (over: Partial<Sender> = {}): Sender => freeze({ playerId: 'a', isHost: true, online: ['a', 'b', 'c'], ...over });
  const guest = sender({ isHost: false });
  const two = teams(team(RED, 'a'), team(BLUE, 'b'));
  const change = (list: Team[] | null, msg: TeamsMessage, from = sender()) => changeTeams(list, freeze(msg), from);

  it.each<TeamsMessage>([{ t: 'teams', count: 0 }, { t: 'teams', count: 2 }, { t: 'teams', count: 3 }, { t: 'deal' }])(
    'keeps %j for the host',
    (msg) => {
      expect(change(two, msg, guest)).toBe('not-host');
      expect(change(null, msg, guest)).toBe('not-host');
    },
  );

  it('starts with empty teams and ends with none', () => {
    expect(change(null, { t: 'teams', count: 3 })).toEqual([team(RED), team(BLUE), team(ORANGE)]);
    expect(change(two, { t: 'teams', count: 0 })).toBeNull();
    expect(change(null, { t: 'teams', count: 0 })).toBeNull();
  });

  it('keeps the members of the teams that stay when resizing', () => {
    const three = teams(team(RED, 'a'), team(BLUE, 'b'), team(ORANGE, 'c'));
    expect(change(three, { t: 'teams', count: 2 })).toEqual([team(RED, 'a'), team(BLUE, 'b')]);
    expect(change(two, { t: 'teams', count: 3 })).toEqual([team(RED, 'a'), team(BLUE, 'b'), team(ORANGE)]);
  });

  it('returns the very same teams when nothing changes', () => {
    expect(change(two, { t: 'teams', count: 2 })).toBe(two);
    expect(change(two, { t: 'team', team: RED }, guest)).toBe(two);
    expect(change(two, { t: 'team', team: null }, sender({ playerId: 'c', isHost: false }))).toBe(two);
  });

  it('lets any player join, move and leave', () => {
    const newcomer = sender({ playerId: 'c', isHost: false });
    expect(change(two, { t: 'team', team: BLUE }, newcomer)).toEqual([team(RED, 'a'), team(BLUE, 'b', 'c')]);
    expect(change(two, { t: 'team', team: BLUE }, guest)).toEqual([team(RED), team(BLUE, 'b', 'a')]);
    expect(change(two, { t: 'team', team: null }, guest)).toEqual([team(RED), team(BLUE, 'b')]);
  });

  it.each<[string, Team[] | null, TeamsMessage]>([
    ['joining with no teams', null, { t: 'team', team: RED }],
    ['leaving with no teams', null, { t: 'team', team: null }],
    ['joining a team not in play', two, { t: 'team', team: GRAY }],
    ['dealing with no teams', null, { t: 'deal' }],
  ])('turns away %s', (_, list, msg) => {
    expect(change(list, msg)).toBe('no-team');
  });

  it('deals exactly the players online', () => {
    const before = teams(team(RED, 'gone', 'a'), team(BLUE, 'away'));
    for (let i = 0; i < 100; i++) {
      const dealt = change(before, { t: 'deal' }, sender({ online: ['a', 'b', 'c', 'd', 'e'] })) as Team[];
      expect(dealt.map((t) => t.id)).toEqual([RED, BLUE]);
      expect(membersOf(dealt)).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(dealt.map((t) => t.members.length)).toEqual([3, 2]);
    }
  });
});

describe('drawLineUp and knownTeams', () => {
  it('puts everyone online in exactly one team', () => {
    const before = teams(team(RED, 'a', 'gone'), team(BLUE, 'b'), team(ORANGE));
    const online = freeze(['a', 'b', 'c', 'd', 'e']);
    for (let i = 0; i < 200; i++) {
      const lined = drawLineUp(before, online)!;
      expect(membersOf(lined)).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(lined.find((t) => t.id === RED)!.members).toContain('a');
      expect(lined.find((t) => t.id === BLUE)!.members).toContain('b');
    }
  });

  it('is null when two teams cannot be filled', () => {
    expect(drawLineUp(teams(team(RED), team(BLUE)), ['a'])).toBeNull();
    expect(drawLineUp(teams(team(RED, 'a', 'b'), team(BLUE)), ['a', 'b'])).toBeNull();
  });

  it('keeps whoever was placed in that team, and nobody else moves', () => {
    const before = teams(team(RED, 'a', 'away'), team(BLUE, 'b'), team(ORANGE));
    const lined = teams(team(RED, 'a'), team(BLUE, 'b', 'c'));
    expect(keepPlaced(before, lined)).toEqual([team(RED, 'a', 'away'), team(BLUE, 'b', 'c'), team(ORANGE)]);
  });

  it('keeps the very same teams when everyone had chosen', () => {
    const before = teams(team(RED, 'a', 'away'), team(BLUE, 'b'));
    expect(keepPlaced(before, teams(team(RED, 'a'), team(BLUE, 'b')))).toBe(before);
  });

  it('drops forgotten players and keeps null', () => {
    const before = teams(team(RED, 'a', 'x'), team(BLUE, 'y'));
    expect(knownTeams(before, new Set(['a', 'b']))).toEqual([team(RED, 'a'), team(BLUE)]);
    expect(knownTeams(null, new Set(['a']))).toBeNull();
  });
});

describe('competitions in teams', () => {
  const game = (gameId: GameId, competition?: Competition) => freeze({ round: 3, gameId, ...(competition ? { competition } : {}) });
  const players = freeze(['a', 'b', 'c', 'd']);
  const lined = teams(team(RED, 'a', 'c'), team(BLUE, 'b', 'd'));

  it('keeps the teams of a race', () => {
    const opened = openCompetition(game(KNIGHT_TOUR_ID), players, 0, lined);
    expect(opened.competition).toStrictEqual({ format: 'race', entrants: [...players], closed: false, teams: lined });
    expect(opened.round).toBe(3);
    expect(publicCompetition(opened, [])).toStrictEqual(opened.competition);
  });

  it('keeps the teams of a knockout', () => {
    const opened = openCompetition(game(DUEL), players, 0, lined);
    const { competition } = opened;
    expect(competition?.format).toBe('knockout');
    expect(competition?.teams).toBe(lined);
    expect([...(competition as { state: KnockoutState }).state.entrants].sort()).toEqual([...players]);
    expect(opened.round).toBe(11);
    expect(publicCompetition(opened, [])).toStrictEqual({ ...competition, live: [], match: null });
  });

  it.each<GameId>([KNIGHT_TOUR_ID, DUEL])('has no teams key without teams in %s', (gameId) => {
    const opened = openCompetition(game(gameId), players, 0, null);
    expect(opened.competition).not.toHaveProperty('teams');
    expect(publicCompetition(opened, [])).not.toHaveProperty('teams');
  });

  it('knows whether a competition is open', () => {
    const race = (closed: boolean): Competition => ({ format: 'race', entrants: ['a'], closed });
    expect(competitionOpen(game(KNIGHT_TOUR_ID, race(false)))).toBe(true);
    expect(competitionOpen(game(KNIGHT_TOUR_ID, race(true)))).toBe(false);
    expect(competitionOpen(game(DUEL, { format: 'knockout', state: createKnockout(['a', 'b'], 0)! }))).toBe(true);
    expect(competitionOpen(game(DUEL, { format: 'knockout', state: finished(['a', 'b']) }))).toBe(false);
    expect(competitionOpen(game(DUEL))).toBe(false);
  });

  it('keeps out of a race in teams only those who are not entrants', () => {
    const race: Competition = { format: 'race', entrants: [...players], closed: false };
    const inTeams = game(KNIGHT_TOUR_ID, { ...race, teams: lined });
    expect(mayRace(inTeams, 'late')).toBe(false);
    expect(mayRace(inTeams, 'a')).toBe(true);
    expect(mayRace(game(KNIGHT_TOUR_ID, race), 'late')).toBe(true);
    expect(mayRace(game(DUEL, { format: 'knockout', state: createKnockout(['a', 'b'], 0)!, teams: lined }), 'late')).toBe(true);
    expect(mayRace(game(KNIGHT_TOUR_ID), 'late')).toBe(true);
  });
});

describe('result models', () => {
  const names = { a: 'Ana', b: 'Beto', c: 'Caro', d: 'Dani' };
  const state = (competition: PublicCompetition | null, attempts: PublicAttempt[] = []): PublicState =>
    freeze({
      code: 'ABCD',
      mode: 'room',
      now: 0,
      host: 'a',
      game: KNIGHT_TOUR_ID,
      players: Object.entries(names).map(([id, name]) => ({ id, name, online: true })),
      seats: [null, null],
      board: null,
      trial: { game: KNIGHT_TOUR_ID, round: 1, size: 5, attempts, mine: null, records: [] },
      duel: null,
      competition,
      teams: null,
    });
  const attempt = (playerId: string, status: PublicAttempt['status'], reach: number, timeMs: number | null, voided = false): PublicAttempt => ({
    playerId,
    status,
    reach,
    timeMs,
    voided,
    startedAt: 0,
    done: reach,
    total: 25,
    goal: 25,
    ranked: true,
  });
  const lined = [team(RED, 'a', 'b'), team(BLUE, 'c', 'd')];
  const race = (list?: Team[]): PublicCompetition => ({ format: 'race', entrants: ['a', 'b', 'c', 'd'], closed: true, ...(list ? { teams: list } : {}) });
  const runs = [attempt('a', 'won', 25, 5000), attempt('b', 'won', 25, 1, true), attempt('c', 'stuck', 10, 900)];

  it('builds the results of a race in teams', () => {
    const model = teamResultModel(state(race(lined), runs), 'a', 'Salto del caballo')!;
    expect(model).toMatchObject({ context: 'Sala ABCD · Salto del caballo', me: 'a', canRepeat: true, hostName: 'Ana' });
    // Four members: the voided run and the one who never started take no place and add nothing.
    expect(model.standings).toEqual([
      { id: RED, place: 1, points: 4, average: 2, members: [{ id: 'a', place: 1, points: 4 }, { id: 'b', place: null, points: 0 }] },
      { id: BLUE, place: 2, points: 3, average: 1.5, members: [{ id: 'c', place: 2, points: 3 }, { id: 'd', place: null, points: 0 }] },
    ]);
    expect(['a', 'b', 'c', 'd'].map(model.detail)).toEqual(['25 casillas · 00:05,0', 'no válido', '10 casillas', 'no empezó']);
    expect(model.lookup('a')).toMatchObject({ name: 'Ana', mine: true });
  });

  it('builds the podium of a race', () => {
    const model = podiumModel(state(race(lined), runs), 'b', 'Salto del caballo')!;
    expect(model.context).toBe('Sala ABCD · Salto del caballo · 3 jugadores');
    expect(model.podium).toEqual({ steps: [{ place: 1, ids: ['a'] }, { place: 2, ids: ['c'] }], rest: [] });
    expect(model.unplaced).toEqual(['b']);
    expect(model.score('d')).toBe('no empezó');
    expect(model.note).toBe('Orden por casillas recorridas y, a igualdad, por tiempo.');
    expect(model).toMatchObject({ canRepeat: false, hostName: 'Ana' });
  });

  // Seats 0 always win over lines a-d, b-c: a, b, d, c; both teams average 2.5 and Red has the winner.
  it('builds the results of a knockout in teams', () => {
    const list = [team(BLUE, 'b', 'd'), team(RED, 'a', 'c')];
    const knockout: PublicCompetition = { format: 'knockout', state: finished(['a', 'b', 'c', 'd']), live: [], match: null, teams: list };
    const model = teamResultModel(state(knockout), 'c', 'Ajedrez')!;
    expect(model).toMatchObject({ context: 'Sala ABCD · Ajedrez', me: 'c', canRepeat: false, hostName: 'Ana' });
    expect(model.standings.map((t) => [t.id, t.place, t.points, t.average])).toEqual([
      [RED, 1, 5, 2.5],
      [BLUE, 2, 5, 2.5],
    ]);
    expect(['a', 'b', 'c', 'd'].map(model.detail)).toEqual(['2 partidas ganadas', '1 partida ganada', '0 partidas ganadas', '1 partida ganada']);
    const podium = podiumModel(state(knockout), 'a', 'Ajedrez')!;
    expect(podium.context).toBe('Sala ABCD · Ajedrez · 4 jugadores');
    expect(podium).toMatchObject({ unplaced: [], note: '', canRepeat: true });
  });

  it('shows the teams being played with and, once it is over, the ones being made up', () => {
    const next = [team(RED, 'b'), team(BLUE, 'a')];
    const shown = (competition: PublicCompetition | null) => currentTeams({ ...state(competition, runs), teams: next });
    const open: PublicCompetition = { format: 'race', entrants: ['a', 'b', 'c', 'd'], closed: false };
    expect(shown({ ...open, teams: lined })).toEqual(lined);
    expect(shown(open)).toBeNull();
    for (const over of [race(lined), race(), null]) expect(shown(over)).toEqual(next);
  });

  it('has no team results without teams or without a competition', () => {
    expect(teamResultModel(state(race(), runs), 'a', 'x')).toBeNull();
    expect(podiumModel(state(race(), runs), 'a', 'x')).not.toBeNull();
    expect(teamResultModel(state(null, runs), 'a', 'x')).toBeNull();
    expect(podiumModel(state(null, runs), 'a', 'x')).toBeNull();
  });
});

describe('inTeamColors', () => {
  const lookup: Lookup = (id) => ({ id, name: id, color: '#000', online: true, mine: id === 'a' });

  it('paints members in their team color and leaves the rest', () => {
    const colored = inTeamColors(lookup, teams(team(RED, 'a'), team(BLUE, 'b')));
    expect(colored('a')).toEqual({ ...lookup('a'), color: TEAM_LOOKS[RED].color });
    expect(colored('b').color).toBe(TEAM_LOOKS[BLUE].color);
    expect(colored('z')).toEqual(lookup('z'));
  });

  it.each([null, undefined])('is the same lookup with teams %s', (none) => {
    expect(inTeamColors(lookup, none)).toBe(lookup);
  });
});
