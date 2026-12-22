import { MIN_ENTRANTS, isReady, knockoutOver, knockoutPlacements, matchesWon, START_LIMIT_MS, type KnockoutState } from '../../shared/competition/knockout';
import { podium } from '../../shared/competition/podium';
import { racePlacements, raceStandings } from '../../shared/competition/race';
import { formatFor, type PublicState } from '../../shared/protocol';
import { h } from '../dom';
import { countText, playersLookup } from './competitors';
import { knockoutView } from './knockout';
import { podiumView, type PodiumModel } from './podium';
import { RACE_NOTES, runScore } from './race';
import { formatTime } from './trial';
import { darkClass, nameOf, secondaryClass, type GameView, type ViewContext } from './types';

const CONFIRM_MS = 4000;
const FLAG_RETRY_MS = 1000;
// How often to ask whether a race still waits for whoever left before starting.
const RACE_FLAG_MS = 5000;
// How often to ask about games that nobody may be looking at.
const UNSEEN_FLAG_MS = 20_000;

type Screen = 'game' | 'bracket' | 'podium';

// Wraps a game's view with what a competition adds: opening it, the bracket and the podium.
export function competitionView(ctx: ViewContext, gameName: string, inner: GameView): GameView {
  let state: PublicState | null = null;
  let me = '';
  let screen: Screen = 'game';
  let shownKey = '';
  let flagSentAt = 0;
  let confirming = false;
  let confirmTimer: ReturnType<typeof setTimeout> | undefined;

  const openHint = h('p', { class: 'min-w-0 flex-1 text-[15px] text-muted' });
  const openButton = h('button', { type: 'button', class: darkClass, onclick: () => compete() });
  const openBar = h('div', { class: 'flex flex-wrap items-center gap-3 rounded-2xl bg-paper p-3' }, openHint, openButton);

  const bracket = knockoutView(ctx, {
    open: (match) => {
      if (knockout()?.match !== match) ctx.send({ t: 'watch', match });
      show('game');
    },
    leave: () => ctx.send({ t: 'withdraw' }),
  });
  const result = podiumView({ repeat: () => compete(), back: () => show(knockout() ? 'bracket' : 'game') });

  const startLine = h('p', { class: 'rounded-xl bg-[#fbecea] px-4 py-3 font-semibold empty:hidden', role: 'timer' });
  const bracketButton = h('button', { type: 'button', class: secondaryClass, onclick: () => show('bracket') }, 'Ver el cuadro');
  const podiumButton = h('button', { type: 'button', class: secondaryClass, onclick: () => show('podium') }, 'Ver el podio');
  const closeButton = h('button', { type: 'button', class: secondaryClass, onclick: () => close() });
  const tools = h('div', { class: 'flex flex-wrap gap-2' }, bracketButton, podiumButton, closeButton);
  const el = h('div', { class: 'flex min-w-0 flex-col gap-4' }, openBar, tools, startLine, result.el, bracket.el, inner.el);

  function knockout(): Extract<PublicState['competition'], { format: 'knockout' }> | null {
    return state?.competition?.format === 'knockout' ? state.competition : null;
  }

  function compete(): void {
    if (state && !ctx.send({ t: 'compete', game: state.game })) ctx.toast('Sin conexión. Reintentando…');
  }

  function close(): void {
    const confirmed = confirming;
    setConfirming(!confirmed);
    if (confirmed) ctx.send({ t: 'close' });
  }

  function setConfirming(on: boolean): void {
    clearTimeout(confirmTimer);
    confirming = on;
    if (on) confirmTimer = setTimeout(() => setConfirming(false), CONFIRM_MS);
    drawClose();
  }

  function drawClose(): void {
    const action = state?.competition?.format === 'race' && (state.trial?.attempts.length ?? 0) > 0 ? 'Cerrar la carrera' : knockout() ? 'Cancelar la eliminatoria' : 'Cancelar la carrera';
    closeButton.textContent = confirming ? `¿${action}? Toca otra vez` : action;
  }

  function show(next: Screen): void {
    screen = next;
    layout();
    el.scrollIntoView({ block: 'nearest' });
  }

  function over(): boolean {
    const competition = state?.competition;
    if (!competition) return false;
    return competition.format === 'race' ? competition.closed : knockoutOver(competition.state);
  }

  function layout(): void {
    if (!state) return;
    const { competition } = state;
    const ended = over();
    const wanted: Screen = !competition || (screen === 'podium' && !ended) ? 'game' : screen === 'bracket' && !knockout() ? 'game' : screen;
    // A new connection no longer watches any game.
    const current: Screen = wanted === 'game' && knockout() && !state.duel ? 'bracket' : wanted;
    const isHost = state.host === me;
    result.el.hidden = current !== 'podium';
    bracket.el.hidden = current !== 'bracket';
    inner.el.hidden = current !== 'game';
    bracketButton.hidden = !knockout() || current === 'bracket';
    podiumButton.hidden = !ended || current === 'podium';
    closeButton.hidden = !isHost || !competition || ended;
    tools.hidden = [bracketButton, podiumButton, closeButton].every((button) => button.hidden);
  }

  // A new match, or the end, brings its screen forward; whoever just finished keeps the final board in front.
  function follow(next: PublicState): void {
    const { competition } = next;
    const ended = over();
    const own = competition?.format === 'knockout' ? ownMatch(competition.state) : null;
    const key = !competition ? '' : [competition.format, next.trial?.round ?? '', ended, own ?? ''].join(':');
    if (key === shownKey) return;
    shownKey = key;
    if (ended) screen = 'podium';
    else if (competition?.format === 'knockout') screen = own !== null || (screen === 'game' && next.duel?.outcome) ? 'game' : 'bracket';
    else screen = 'game';
  }

  function ownMatch(knockoutState: KnockoutState): number | null {
    const id = knockoutState.matches.findIndex((match) => isReady(match) && match.players.includes(me));
    return id < 0 ? null : id;
  }

  function podiumModel(next: PublicState): PodiumModel | null {
    const base = { lookup: playersLookup(next, me), canRepeat: next.host === me, hostName: nameOf(next, next.host) };
    const title = (count: number): string => `Sala ${next.code} · ${gameName} · ${countText(count, 'jugador', 'jugadores')}`;
    if (next.competition?.format === 'race' && next.trial) {
      const { game, attempts } = next.trial;
      const standings = raceStandings(game, attempts);
      const runs = new Map(standings.map(({ run }) => [run.playerId, run]));
      return {
        ...base,
        context: title(attempts.length),
        podium: podium(racePlacements(standings)),
        unplaced: standings.filter((s) => s.place === null).map((s) => s.run.playerId),
        score: (id) => runScore(game, runs.get(id)!),
        note: RACE_NOTES[game],
      };
    }
    if (next.competition?.format !== 'knockout') return null;
    const { state: bracketState } = next.competition;
    return {
      ...base,
      context: title(bracketState.entrants.length),
      podium: podium(knockoutPlacements(bracketState)),
      unplaced: [],
      score: (id) => countText(matchesWon(bracketState, id), 'partida ganada', 'partidas ganadas'),
      note: '',
    };
  }

  function render(next: PublicState, myId: string): void {
    state = next;
    me = myId;
    const { competition } = next;
    follow(next);
    renderOpening(next);
    if (competition?.format === 'knockout') {
      bracket.render({ game: gameName, knockout: competition.state, live: new Set(competition.live), me, lookup: playersLookup(next, me) });
    }
    const model = over() ? podiumModel(next) : null;
    if (model) result.render(model);
    if (confirming && over()) setConfirming(false);
    drawClose();
    inner.render(next, me);
    layout();
    tick();
  }

  function renderOpening(next: PublicState): void {
    const format = formatFor(next.game);
    const online = next.players.filter((p) => p.online).length;
    const busy = (next.trial?.attempts.some((a) => a.status === 'playing') ?? false) || (next.duel?.clock.running ?? false);
    openBar.hidden = format === null || next.mode === 'solo' || next.competition !== null || next.host !== me || busy;
    openButton.disabled = online < MIN_ENTRANTS;
    openButton.textContent = format === 'race' ? 'Abrir carrera' : 'Abrir eliminatoria';
    openHint.textContent =
      online < MIN_ENTRANTS
        ? 'Para competir hacen falta al menos 2 personas conectadas.'
        : format === 'race'
          ? `Compitan ${online} en la misma prueba: gana quien termine en menos tiempo.`
          : `Compitan ${online} por rondas, con sorteo, hasta tener 1.º, 2.º y 3.º.`;
  }

  function waitsForAbsent(): boolean {
    const { competition, trial, players } = state ?? {};
    if (competition?.format !== 'race' || competition.closed || !trial?.attempts.length) return false;
    const online = new Set(players?.filter((p) => p.online).map((p) => p.id));
    const started = new Set(trial.attempts.map((a) => a.playerId));
    return trial.attempts.every((a) => a.status !== 'playing') && !competition.entrants.some((id) => online.has(id) && !started.has(id));
  }

  function tick(): void {
    inner.tick?.();
    bracket.tick();
    const competition = knockout();
    const own = competition && ownMatch(competition.state);
    const waiting = competition?.state.matches.flatMap((match, id) => (isReady(match) && !competition.live.includes(id) ? [match.readyAt + START_LIMIT_MS] : [])) ?? [];
    const match = own === null || own === undefined ? undefined : competition?.state.matches[own];
    const pending = own !== null && isReady(match) && !competition?.live.includes(own);
    startLine.textContent = pending && screen === 'game' ? `Te toca jugar · quedan ${formatTime(match.readyAt + START_LIMIT_MS - ctx.serverNow())} para empezar` : '';
    // The room decides with its own clock; this only asks it to look.
    const late = waiting.some((at) => ctx.serverNow() >= at);
    const unseen = competition?.live.some((id) => id !== competition.match) ?? false;
    const every = late ? FLAG_RETRY_MS : waitsForAbsent() ? RACE_FLAG_MS : unseen ? UNSEEN_FLAG_MS : Infinity;
    if (Date.now() - flagSentAt >= every) {
      flagSentAt = Date.now();
      ctx.send({ t: 'flag' });
    }
  }

  setConfirming(false);
  return { el, render, tick };
}
