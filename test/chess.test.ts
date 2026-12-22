import { describe, expect, it } from 'vitest';
import {
  START_FEN,
  applyMove,
  formatMove,
  initialBoard,
  insufficientMaterial,
  isAttacked,
  legalMoves,
  parseFen,
  parseMove,
  perft,
  publicChess,
  sanOf,
  stateFromFen,
  toFen,
  type ChessState,
} from '../src/shared/games/chess';
import { parseSquare } from '../src/shared/games/two-player';

function sq(name: string): number {
  const index = parseSquare(name);
  if (index === null) throw new Error(`bad square ${name}`);
  return index;
}

function fenState(fen: string): ChessState {
  const state = stateFromFen(fen);
  if (!state) throw new Error(`bad fen ${fen}`);
  return state;
}

function play(state: ChessState, uci: string): ChessState {
  const move = parseMove(uci);
  if (!move) throw new Error(`unparsable ${uci}`);
  const verdict = applyMove(state, state.turn, move);
  if (!verdict.ok) throw new Error(`rejected ${uci}: ${verdict.reason}`);
  return verdict.state;
}

function playAll(state: ChessState, moves: string[]): ChessState {
  return moves.reduce(play, state);
}

function movesOf(fen: string): string[] {
  return legalMoves(parseFen(fen)!).map(formatMove).sort();
}

function sanFor(fen: string, uci: string): string {
  return sanOf(parseFen(fen)!, parseMove(uci)!);
}

function reasonOf(state: ChessState): string | null {
  return state.outcome ? state.outcome.reason : null;
}

describe('chess perft', () => {
  const cases: [string, string, number[]][] = [
    ['start position', START_FEN, [20, 400, 8902, 197281]],
    ['Kiwipete', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
    ['position 3', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238]],
    ['position 4', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467]],
    ['position 4 mirrored', 'r2q1rk1/pP1p2pp/Q4n2/bbp1p3/Np6/1B3NBn/pPPP1PPP/R3K2R b KQ - 0 1', [6, 264, 9467]],
    ['position 5', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
    ['position 6', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890]],
  ];
  for (const [name, fen, expected] of cases) {
    it(`matches the published node counts for ${name}`, { timeout: 60_000 }, () => {
      const position = parseFen(fen)!;
      expect(position).not.toBeNull();
      expect(expected.map((_, i) => perft(position, i + 1))).toEqual(expected);
    });
  }
  it('counts depth 0 as one node', () => {
    expect(perft(parseFen(START_FEN)!, 0)).toBe(1);
  });
});

describe('chess FEN', () => {
  it('round-trips the start position and others', () => {
    for (const fen of [
      START_FEN,
      'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
      '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 12 34',
      'r3k2r/8/8/8/8/8/8/R3K2R w Kq - 0 1',
    ]) {
      expect(toFen(parseFen(fen)!), fen).toBe(fen);
    }
  });
  it('parses fields into the position', () => {
    const position = parseFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b Kq e3 7 12')!;
    expect(position.turn).toBe(1);
    expect(position.castling).toBe('Kq');
    expect(position.ep).toBe(sq('e3'));
    expect(position.halfmove).toBe(7);
    expect(position.fullmove).toBe(12);
    expect(position.board).toHaveLength(64);
    expect(position.board[sq('a1')]).toBe('R');
    expect(position.board[sq('e4')]).toBe('P');
    expect(position.board[sq('e8')]).toBe('k');
  });
  it('defaults the clocks when they are missing', () => {
    const position = parseFen('4k3/8/8/8/8/8/8/4K3 w - -')!;
    expect(position.halfmove).toBe(0);
    expect(position.fullmove).toBe(1);
  });
  it('rejects invalid FENs', () => {
    const bad = [
      '',
      'nonsense',
      '4k3/8/8/8/8/8/8/8 w - - 0 1',
      '8/8/8/8/8/8/8/4K3 w - - 0 1',
      '4k3/8/8/8/8/8/8/4KK2 w - - 0 1',
      '4kk2/8/8/8/8/8/8/4K3 w - - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNRR w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR KQkq - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkqX - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w QK - 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq z9 0 1',
      '4k3/8/8/8/8/3P4/4P3/4K3 w - e4 0 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e6 0 1',
      'rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR b KQkq e6 0 2',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - -1 1',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 0',
      'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - x 1',
      'rnbqkbxr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    ];
    for (const fen of bad) {
      expect(parseFen(fen), JSON.stringify(fen)).toBeNull();
      expect(stateFromFen(fen), JSON.stringify(fen)).toBeNull();
    }
  });
  it('builds the initial state', () => {
    const state = initialBoard();
    expect(toFen(state)).toBe(START_FEN);
    expect(state.check).toBe(false);
    expect(state.last).toBeNull();
    expect(state.outcome).toBeNull();
    expect(legalMoves(state)).toHaveLength(20);
  });
});

describe('chess parseMove / formatMove', () => {
  it('parses UCI strings, case-insensitively', () => {
    expect(parseMove('e2e4')).toEqual({ from: sq('e2'), to: sq('e4') });
    expect(parseMove('E2E4')).toEqual({ from: sq('e2'), to: sq('e4') });
    expect(parseMove('e7e8q')).toEqual({ from: sq('e7'), to: sq('e8'), promotion: 'q' });
    expect(parseMove('a7b8N')).toEqual({ from: sq('a7'), to: sq('b8'), promotion: 'n' });
  });
  it('parses the object form', () => {
    expect(parseMove({ from: 'e2', to: 'e4' })).toEqual({ from: sq('e2'), to: sq('e4') });
    expect(parseMove({ from: 'e7', to: 'e8', promotion: 'r' })).toEqual({ from: sq('e7'), to: sq('e8'), promotion: 'r' });
  });
  it('rejects bad inputs', () => {
    const bad: unknown[] = [
      null,
      undefined,
      5,
      true,
      [],
      {},
      '',
      'e2',
      'e2e2',
      'e9e4',
      'i2e4',
      'e7e8k',
      'e7e8p',
      'e7e8qq',
      'e2e4 ',
      'e2-e4',
      'x'.repeat(1000),
      { from: 12, to: 28 },
      { from: 'e2' },
      { from: 'e2', to: 'e2' },
      { from: 'e2', to: 'e4', promotion: 5 },
      { from: 'e2', to: 'e4', promotion: null },
      { from: 'e7', to: 'e8', promotion: 'k' },
    ];
    for (const value of bad) expect(parseMove(value), JSON.stringify(value)).toBeNull();
  });
  it('formats the canonical UCI string', () => {
    expect(formatMove({ from: sq('e2'), to: sq('e4') })).toBe('e2e4');
    expect(formatMove({ from: sq('e7'), to: sq('e8'), promotion: 'q' })).toBe('e7e8q');
  });
});

describe('chess applyMove basics', () => {
  it('plays a move and returns the canonical string, san and next state', () => {
    const verdict = applyMove(initialBoard(), 0, parseMove('E2E4')!);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.move).toBe('e2e4');
    expect(verdict.san).toBe('e4');
    expect(verdict.state.turn).toBe(1);
    expect(verdict.state.last).toBe('e2e4');
    expect(verdict.state.ep).toBe(sq('e3'));
    expect(verdict.state.halfmove).toBe(0);
    expect(verdict.state.fullmove).toBe(1);
    expect(toFen(verdict.state)).toBe('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
  });
  it('advances the fullmove counter after black and the halfmove clock on quiet moves', () => {
    const state = playAll(initialBoard(), ['g1f3', 'g8f6']);
    expect(state.fullmove).toBe(2);
    expect(state.halfmove).toBe(2);
  });
  it('rejects the wrong seat', () => {
    expect(applyMove(initialBoard(), 1, parseMove('e7e5')!)).toEqual({ ok: false, reason: 'not-your-turn' });
    expect(applyMove(initialBoard(), 2, parseMove('e2e4')!)).toEqual({ ok: false, reason: 'not-your-turn' });
  });
  it('rejects illegal moves as bad-move', () => {
    const state = initialBoard();
    for (const uci of ['e2e5', 'e1e2', 'a1a3', 'e7e5', 'e4e5', 'b1b3', 'f1c4', 'e2e4q', 'e2d3']) {
      expect(applyMove(state, 0, parseMove(uci)!), uci).toEqual({ ok: false, reason: 'bad-move' });
    }
  });
  it('rejects a move that leaves the king in check and a move of a pinned piece', () => {
    const state = fenState('4k3/8/8/8/8/8/4r3/4K2R w - - 0 1');
    expect(applyMove(state, 0, parseMove('h1h2')!)).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyMove(state, 0, parseMove('e1e2')!).ok).toBe(true);
    const pinned = fenState('4r1k1/8/8/8/8/8/4N3/4K3 w - - 0 1');
    expect(applyMove(pinned, 0, parseMove('e2c3')!)).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('does not mutate the input state, on success or rejection', () => {
    const state = initialBoard();
    const before = JSON.stringify(state);
    applyMove(state, 0, parseMove('e2e5')!);
    applyMove(state, 1, parseMove('e7e5')!);
    applyMove(state, 0, parseMove('e2e4')!);
    expect(JSON.stringify(state)).toBe(before);
  });
  it('rejects every move once the game is over', () => {
    const mated = playAll(initialBoard(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(mated.outcome).not.toBeNull();
    expect(applyMove(mated, 0, parseMove('a2a3')!)).toEqual({ ok: false, reason: 'game-over' });
    expect(applyMove(mated, 1, parseMove('a7a6')!)).toEqual({ ok: false, reason: 'game-over' });
    expect(applyMove(mated, 0, parseMove('e2e5')!)).toEqual({ ok: false, reason: 'game-over' });
  });
  it('detects attacked squares', () => {
    const cells = parseFen(START_FEN)!.board.split('');
    expect(isAttacked(cells, sq('e3'), 0)).toBe(true);
    expect(isAttacked(cells, sq('e4'), 0)).toBe(false);
    expect(isAttacked(cells, sq('e6'), 1)).toBe(true);
  });
});

describe('chess endings', () => {
  it("ends with fool's mate", () => {
    const state = playAll(initialBoard(), ['f2f3', 'e7e5', 'g2g4']);
    expect(state.outcome).toBeNull();
    const verdict = applyMove(state, 1, parseMove('d8h4')!);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.san).toBe('Dh4#');
    expect(verdict.state.check).toBe(true);
    expect(verdict.state.outcome).toEqual({ kind: 'win', seat: 1, reason: 'checkmate' });
  });
  it('ends with a back-rank mate', () => {
    const state = fenState('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1');
    const verdict = applyMove(state, 0, parseMove('a1a8')!);
    expect(verdict.ok && verdict.san).toBe('Ta8#');
    expect(verdict.ok && verdict.state.outcome).toEqual({ kind: 'win', seat: 0, reason: 'checkmate' });
  });
  it('is only check when the king can escape', () => {
    const escape = play(fenState('4k3/8/8/8/8/8/8/R3K3 w - - 0 1'), 'a1a8');
    expect(escape.check).toBe(true);
    expect(escape.outcome).toBeNull();
  });
  it('ends in stalemate', () => {
    const verdict = applyMove(fenState('7k/8/6K1/8/8/8/5Q2/8 w - - 0 1'), 0, parseMove('f2f7')!);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.san).toBe('Df7');
    expect(verdict.state.check).toBe(false);
    expect(verdict.state.outcome).toEqual({ kind: 'draw', reason: 'stalemate' });
  });
  it('knows the immediate outcome of a FEN', () => {
    expect(fenState('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').outcome).toEqual({ kind: 'draw', reason: 'stalemate' });
    expect(fenState('R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1').outcome).toEqual({ kind: 'win', seat: 0, reason: 'checkmate' });
  });

  describe('insufficient material', () => {
    const board = (fen: string): string => parseFen(fen)!.board;
    it('is true for K v K, K+minor v K and same-colour bishops', () => {
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/4K3 w - - 0 1'))).toBe(true);
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/3BK3 w - - 0 1'))).toBe(true);
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/3NK3 w - - 0 1'))).toBe(true);
      expect(insufficientMaterial(board('3bk3/8/8/8/8/8/8/4K3 w - - 0 1'))).toBe(true);
      expect(insufficientMaterial(board('3nk3/8/8/8/8/8/8/4K3 w - - 0 1'))).toBe(true);
      expect(insufficientMaterial(board('4kb2/8/8/8/8/8/8/2B1K3 w - - 0 1'))).toBe(true);
      expect(insufficientMaterial(board('4k3/8/8/8/8/4B3/8/2B1K3 w - - 0 1'))).toBe(true);
    });
    it('is false when mate is still possible', () => {
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/2B1KB2 w - - 0 1'))).toBe(false);
      expect(insufficientMaterial(board('4k1b1/8/8/8/8/8/8/2B1K3 w - - 0 1'))).toBe(false);
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/2N1K1N1 w - - 0 1'))).toBe(false);
      expect(insufficientMaterial(board('4kb2/8/8/8/8/8/8/3NK3 w - - 0 1'))).toBe(false);
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/3RK3 w - - 0 1'))).toBe(false);
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'))).toBe(false);
      expect(insufficientMaterial(board('4k3/8/8/8/8/8/8/3QK3 w - - 0 1'))).toBe(false);
    });
    it('draws automatically when a capture leaves K v K', () => {
      const verdict = applyMove(fenState('4k3/8/8/8/8/8/4q3/4K3 w - - 0 1'), 0, parseMove('e1e2')!);
      expect(verdict.ok && verdict.state.outcome).toEqual({ kind: 'draw', reason: 'insufficient-material' });
    });
    it('draws when a capture leaves K+B v K', () => {
      const verdict = applyMove(fenState('4k3/8/8/8/8/8/4q3/4KB2 w - - 0 1'), 0, parseMove('e1e2')!);
      expect(verdict.ok && verdict.state.outcome).toEqual({ kind: 'draw', reason: 'insufficient-material' });
    });
    it('draws when a capture leaves K+N v K', () => {
      const verdict = applyMove(fenState('4k3/8/8/8/8/8/4q3/4K1N1 w - - 0 1'), 0, parseMove('e1e2')!);
      expect(verdict.ok && verdict.state.outcome).toEqual({ kind: 'draw', reason: 'insufficient-material' });
    });
    it('draws for same-colour bishops after a capture', () => {
      const verdict = applyMove(fenState('4kb2/8/8/8/8/8/4q3/2B1K3 w - - 0 1'), 0, parseMove('e1e2')!);
      expect(verdict.ok && verdict.state.outcome).toEqual({ kind: 'draw', reason: 'insufficient-material' });
    });
    it('does not draw with opposite-colour bishops, two knights or a pawn', () => {
      expect(fenState('4k1b1/8/8/8/8/8/8/2B1K3 w - - 0 1').outcome).toBeNull();
      expect(fenState('4k3/8/8/8/8/8/8/2N1K1N1 w - - 0 1').outcome).toBeNull();
      expect(fenState('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1').outcome).toBeNull();
      const verdict = applyMove(fenState('4k3/8/8/8/8/8/4q3/2N1K1N1 w - - 0 1'), 0, parseMove('e1e2')!);
      expect(verdict.ok && verdict.state.outcome).toBeNull();
    });
  });

  describe('fifty-move rule', () => {
    it('draws on the move that brings the halfmove clock to 100', () => {
      const state = fenState('4k3/8/8/8/8/8/8/R3K3 w - - 98 80');
      const first = play(state, 'a1a2');
      expect(first.halfmove).toBe(99);
      expect(first.outcome).toBeNull();
      const second = play(first, 'e8d8');
      expect(second.halfmove).toBe(100);
      expect(second.outcome).toEqual({ kind: 'draw', reason: 'fifty-moves' });
    });
    it('draws when a quiet move follows halfmove 99', () => {
      const next = play(fenState('4k3/8/8/8/8/8/8/R3K3 w - - 99 80'), 'a1a2');
      expect(next.outcome).toEqual({ kind: 'draw', reason: 'fifty-moves' });
    });
    it('lets checkmate on the 100th ply win', () => {
      const next = play(fenState('6k1/5ppp/8/8/8/8/8/R5K1 w - - 99 80'), 'a1a8');
      expect(next.halfmove).toBe(100);
      expect(next.outcome).toEqual({ kind: 'win', seat: 0, reason: 'checkmate' });
    });
    it('resets the clock on a pawn move or a capture', () => {
      const pawn = play(fenState('4k3/8/8/8/8/8/4P3/R3K3 w - - 99 80'), 'e2e3');
      expect(pawn.halfmove).toBe(0);
      expect(pawn.outcome).toBeNull();
      const capture = play(fenState('4k3/8/8/8/8/r7/8/R3K3 w - - 99 80'), 'a1a3');
      expect(capture.halfmove).toBe(0);
      expect(capture.outcome).toBeNull();
    });
  });

  describe('threefold repetition', () => {
    const shuffle = ['g1f3', 'g8f6', 'f3g1', 'f6g8'];
    it('draws on the ply that reaches the third occurrence, not before', () => {
      let state = initialBoard();
      const outcomes: (string | null)[] = [];
      for (const uci of [...shuffle, ...shuffle]) {
        state = play(state, uci);
        outcomes.push(reasonOf(state));
      }
      expect(outcomes).toEqual([null, null, null, null, null, null, null, 'repetition']);
      expect(state.outcome).toEqual({ kind: 'draw', reason: 'repetition' });
      expect(applyMove(state, 0, parseMove('e2e4')!)).toEqual({ ok: false, reason: 'game-over' });
    });
    it('is not triggered by two occurrences', () => {
      expect(playAll(initialBoard(), shuffle).outcome).toBeNull();
    });
    it('resets after an irreversible move', () => {
      let state = playAll(initialBoard(), [...shuffle, 'e2e4', 'e7e5']);
      for (const uci of ['g1f3', 'g8f6', 'f3g1', 'f6g8', 'g1f3', 'g8f6', 'f3g1']) {
        state = play(state, uci);
        expect(state.outcome).toBeNull();
      }
      expect(reasonOf(play(state, 'f6g8'))).toBe('repetition');
    });
    it('ignores an en-passant square that cannot be captured', () => {
      let state = play(initialBoard(), 'e2e4');
      const outcomes: (string | null)[] = [];
      for (const uci of ['g8f6', 'b1c3', 'f6g8', 'c3b1', 'g8f6', 'b1c3', 'f6g8', 'c3b1']) {
        state = play(state, uci);
        outcomes.push(reasonOf(state));
      }
      expect(outcomes).toEqual([null, null, null, null, null, null, null, 'repetition']);
    });
    it('keeps a capturable en-passant square in the key', () => {
      let state = fenState('4k3/8/8/8/3pP3/8/8/4K3 b - e3 0 1');
      const outcomes: (string | null)[] = [];
      for (const uci of ['e8d8', 'e1d1', 'd8e8', 'd1e1', 'e8d8', 'e1d1', 'd8e8', 'd1e1', 'e8d8']) {
        state = play(state, uci);
        outcomes.push(reasonOf(state));
      }
      expect(outcomes).toEqual([null, null, null, null, null, null, null, null, 'repetition']);
    });
    it('treats different castling rights as different positions', () => {
      let state = fenState('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1');
      const outcomes: (string | null)[] = [];
      for (const uci of ['h1g1', 'h8g8', 'g1h1', 'g8h8', 'h1g1', 'h8g8', 'g1h1', 'g8h8', 'h1g1', 'h8g8']) {
        state = play(state, uci);
        outcomes.push(reasonOf(state));
      }
      expect(outcomes).toEqual([null, null, null, null, null, null, null, null, null, 'repetition']);
    });
  });
});

describe('chess castling', () => {
  const open = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
  it('castles on both sides for white', () => {
    expect(movesOf(open)).toEqual(expect.arrayContaining(['e1g1', 'e1c1']));
    const short = applyMove(fenState(open), 0, parseMove('e1g1')!);
    expect(short.ok && short.san).toBe('O-O');
    expect(short.ok && short.state.board[sq('f1')]).toBe('R');
    expect(short.ok && short.state.board[sq('g1')]).toBe('K');
    expect(short.ok && short.state.board[sq('h1')]).toBe('.');
    expect(short.ok && short.state.castling).toBe('kq');
    const long = applyMove(fenState(open), 0, parseMove('e1c1')!);
    expect(long.ok && long.san).toBe('O-O-O');
    expect(long.ok && long.state.board[sq('d1')]).toBe('R');
    expect(long.ok && long.state.board[sq('c1')]).toBe('K');
    expect(long.ok && long.state.board[sq('a1')]).toBe('.');
    expect(long.ok && long.state.castling).toBe('kq');
  });
  it('castles on both sides for black', () => {
    const state = fenState('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1');
    const short = applyMove(state, 1, parseMove('e8g8')!);
    expect(short.ok && short.san).toBe('O-O');
    expect(short.ok && short.state.board[sq('f8')]).toBe('r');
    expect(short.ok && short.state.board[sq('g8')]).toBe('k');
    expect(short.ok && short.state.castling).toBe('KQ');
    const long = applyMove(state, 1, parseMove('e8c8')!);
    expect(long.ok && long.san).toBe('O-O-O');
    expect(long.ok && long.state.board[sq('d8')]).toBe('r');
    expect(long.ok && long.state.board[sq('c8')]).toBe('k');
  });
  it('is blocked by pieces between king and rook', () => {
    const moves = movesOf('r3k2r/8/8/8/8/8/8/RN2KB1R w KQkq - 0 1');
    expect(moves).not.toContain('e1g1');
    expect(moves).not.toContain('e1c1');
    expect(movesOf('r3k2r/8/8/8/8/8/8/R2QK1NR w KQkq - 0 1')).not.toContain('e1c1');
    expect(movesOf('r3k2r/8/8/8/8/8/8/R2QK1NR w KQkq - 0 1')).not.toContain('e1g1');
    expect(movesOf('r3k2r/8/8/8/8/8/8/R3K1NR w KQkq - 0 1')).toContain('e1c1');
  });
  it('is illegal through an attacked square', () => {
    const moves = movesOf('4kr2/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(moves).not.toContain('e1g1');
    expect(moves).toContain('e1c1');
    const longBlocked = movesOf('3rk3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(longBlocked).not.toContain('e1c1');
    expect(longBlocked).toContain('e1g1');
  });
  it('is illegal into check', () => {
    const moves = movesOf('4k1r1/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(moves).not.toContain('e1g1');
    expect(moves).toContain('e1c1');
  });
  it('is illegal out of check', () => {
    const moves = movesOf('4r1k1/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    expect(moves).not.toContain('e1g1');
    expect(moves).not.toContain('e1c1');
  });
  it('allows long castling when only the b-file square is attacked', () => {
    expect(movesOf('1r2k3/8/8/8/8/8/8/R3K3 w Q - 0 1')).toContain('e1c1');
  });
  it('is lost after the king moves, even if it returns', () => {
    let state = fenState(open);
    state = playAll(state, ['e1e2', 'e8e7']);
    expect(state.castling).toBe('');
    state = playAll(state, ['e2e1', 'e7e8']);
    const moves = legalMoves(state).map(formatMove);
    expect(moves).not.toContain('e1g1');
    expect(moves).not.toContain('e1c1');
  });
  it('is lost on one side after that rook moves, even if it returns', () => {
    let state = fenState(open);
    state = playAll(state, ['h1h2', 'e8e7', 'h2h1', 'e7e8']);
    expect(state.castling).toBe('Q');
    const moves = legalMoves(state).map(formatMove);
    expect(moves).not.toContain('e1g1');
    expect(moves).toContain('e1c1');
    expect(playAll(fenState(open), ['a1a2']).castling).toBe('Kkq');
  });
  it('is lost when the rook is captured on its square', () => {
    const captured = play(fenState('4k2r/8/8/8/8/8/8/R3K2R b KQ - 0 1'), 'h8h1');
    expect(captured.castling).toBe('Q');
    const other = play(fenState('r3k3/8/8/8/8/8/8/R3K2R b KQ - 0 1'), 'a8a1');
    expect(other.castling).toBe('K');
    const black = play(fenState('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'h1h8');
    expect(black.castling).toBe('Qq');
  });
  it('needs the rook to be there', () => {
    expect(movesOf('4k3/8/8/8/8/8/8/4K3 w KQ - 0 1')).not.toContain('e1g1');
    expect(movesOf('4k3/8/8/8/8/8/8/4K2N w KQ - 0 1')).not.toContain('e1g1');
  });
});

describe('chess en passant', () => {
  it('captures en passant and removes the passed pawn', () => {
    const state = fenState('4k3/8/8/pP6/8/8/8/4K3 w - a6 0 1');
    const verdict = applyMove(state, 0, parseMove('b5a6')!);
    expect(verdict.ok).toBe(true);
    if (!verdict.ok) return;
    expect(verdict.san).toBe('bxa6');
    expect(verdict.state.board[sq('a6')]).toBe('P');
    expect(verdict.state.board[sq('a5')]).toBe('.');
    expect(verdict.state.board[sq('b5')]).toBe('.');
    expect(verdict.state.halfmove).toBe(0);
  });
  it('captures en passant as black', () => {
    const state = play(fenState('4k3/8/8/8/3p4/8/4P3/4K3 w - - 0 1'), 'e2e4');
    expect(state.ep).toBe(sq('e3'));
    const verdict = applyMove(state, 1, parseMove('d4e3')!);
    expect(verdict.ok && verdict.state.board[sq('e4')]).toBe('.');
    expect(verdict.ok && verdict.state.board[sq('e3')]).toBe('p');
  });
  it('forbids en passant that exposes the king along the rank', () => {
    const fen = '8/8/8/KPp4r/8/8/8/7k w - c6 0 1';
    const moves = movesOf(fen);
    expect(moves).not.toContain('b5c6');
    expect(moves).toContain('b5b6');
    expect(applyMove(fenState(fen), 0, parseMove('b5c6')!)).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('is available only on the very next ply', () => {
    const state = fenState('4k3/3p4/8/4P3/8/8/8/4K3 b - - 0 1');
    const pushed = play(state, 'd7d5');
    expect(pushed.ep).toBe(sq('d6'));
    expect(legalMoves(pushed).map(formatMove)).toContain('e5d6');
    const later = playAll(state, ['d7d5', 'e1d1', 'e8e7']);
    expect(later.ep).toBeNull();
    expect(applyMove(later, 0, parseMove('e5d6')!)).toEqual({ ok: false, reason: 'bad-move' });
  });
  it('sets the ep square only after a double step', () => {
    expect(play(initialBoard(), 'e2e3').ep).toBeNull();
    expect(play(initialBoard(), 'e2e4').ep).toBe(sq('e3'));
  });
  it('removes the passed pawn on the edge files too', () => {
    const real = fenState('4k3/8/8/8/6Pp/8/8/4K3 b - g3 0 1');
    const ok = applyMove(real, 1, parseMove('h4g3')!);
    expect(ok.ok && ok.state.board[sq('g4')]).toBe('.');
    expect(ok.ok && ok.state.board[sq('g3')]).toBe('p');
  });
});

describe('chess promotion', () => {
  const fen = '8/P6k/8/8/8/8/8/K7 w - - 0 1';
  it('offers all four pieces', () => {
    expect(movesOf(fen)).toEqual(expect.arrayContaining(['a7a8q', 'a7a8r', 'a7a8b', 'a7a8n']));
    expect(movesOf(fen)).not.toContain('a7a8');
    expect(legalMoves(parseFen(fen)!)).toHaveLength(7);
  });
  it('promotes to each piece with the right SAN', () => {
    const expected: Record<string, [string, string]> = { q: ['Q', 'a8=D'], r: ['R', 'a8=T'], b: ['B', 'a8=A'], n: ['N', 'a8=C'] };
    for (const [piece, [letter, san]] of Object.entries(expected)) {
      const verdict = applyMove(fenState(fen), 0, parseMove(`a7a8${piece}`)!);
      expect(verdict.ok, piece).toBe(true);
      if (!verdict.ok) continue;
      expect(verdict.state.board[sq('a8')]).toBe(letter);
      expect(verdict.state.board[sq('a7')]).toBe('.');
      expect(verdict.san).toBe(san);
      expect(verdict.move).toBe(`a7a8${piece}`);
    }
  });
  it('rejects a promotion without a piece and a piece without a promotion', () => {
    expect(applyMove(fenState(fen), 0, parseMove('a7a8')!)).toEqual({ ok: false, reason: 'bad-move' });
    expect(applyMove(fenState('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1'), 0, parseMove('e2e4q')!)).toEqual({ ok: false, reason: 'bad-move' });
    expect(parseMove('a7a8k')).toBeNull();
  });
  it('promotes with a capture', () => {
    const verdict = applyMove(fenState('1n6/P6k/8/8/8/8/8/K7 w - - 0 1'), 0, parseMove('a7b8q')!);
    expect(verdict.ok && verdict.san).toBe('axb8=D');
    expect(verdict.ok && verdict.state.board[sq('b8')]).toBe('Q');
  });
  it('promotes for black with lowercase pieces', () => {
    const verdict = applyMove(fenState('4k3/8/8/8/8/8/p7/4K3 b - - 0 1'), 1, parseMove('a2a1n')!);
    expect(verdict.ok && verdict.state.board[sq('a1')]).toBe('n');
  });
  it('shows mate on a promotion', () => {
    expect(sanFor('6k1/4Pppp/8/8/8/8/8/K7 w - - 0 1', 'e7e8q')).toBe('e8=D#');
  });
});

describe('chess SAN', () => {
  it('writes simple pawn and piece moves in Spanish', () => {
    expect(sanFor(START_FEN, 'e2e4')).toBe('e4');
    expect(sanFor(START_FEN, 'g1f3')).toBe('Cf3');
    expect(sanFor('4k3/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1a5')).toBe('Ta5');
    expect(sanFor('4k3/8/8/8/8/8/8/3QK3 w - - 0 1', 'd1d5')).toBe('Dd5');
    expect(sanFor('4k3/8/8/8/8/8/8/2B1K3 w - - 0 1', 'c1g5')).toBe('Ag5');
    expect(sanFor('4k3/8/8/8/8/8/8/4K3 w - - 0 1', 'e1e2')).toBe('Re2');
  });
  it('writes captures', () => {
    const afterD5 = playAll(initialBoard(), ['e2e4', 'd7d5']);
    expect(sanOf(afterD5, parseMove('e4d5')!)).toBe('exd5');
    expect(sanFor('4k3/8/8/3p4/8/8/8/3QK3 w - - 0 1', 'd1d5')).toBe('Dxd5');
  });
  it('writes check', () => {
    expect(sanFor('4k3/8/8/8/8/8/8/R3K3 w - - 0 1', 'a1a8')).toBe('Ta8+');
  });
  it('disambiguates knights by file', () => {
    const fen = '4k3/8/8/8/8/8/8/1N2KN2 w - - 0 1';
    expect(sanFor(fen, 'b1d2')).toBe('Cbd2');
    expect(sanFor(fen, 'f1d2')).toBe('Cfd2');
  });
  it('disambiguates knights by rank when they share a file', () => {
    const fen = '4k3/8/8/8/8/N7/8/N3K3 w - - 0 1';
    expect(sanFor(fen, 'a1c2')).toBe('C1c2');
    expect(sanFor(fen, 'a3c2')).toBe('C3c2');
  });
  it('disambiguates rooks', () => {
    const fen = '4k3/8/8/8/8/8/4K3/R6R w - - 0 1';
    expect(sanFor(fen, 'a1d1')).toBe('Tad1');
    expect(sanFor(fen, 'h1d1')).toBe('Thd1');
  });
  it('uses the full square when file and rank are both shared', () => {
    expect(sanFor('4k3/8/8/8/8/Q7/8/Q1Q1K3 w - - 0 1', 'a1b2')).toBe('Da1b2');
  });
  it('does not disambiguate against a pinned piece', () => {
    expect(sanFor('5rk1/8/8/8/8/5N2/8/1N3K2 w - - 0 1', 'b1d2')).toBe('Cd2');
  });
  it('writes castling', () => {
    const fen = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    expect(sanFor(fen, 'e1g1')).toBe('O-O');
    expect(sanFor(fen, 'e1c1')).toBe('O-O-O');
    expect(sanFor('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'e8g8')).toBe('O-O');
    expect(sanFor('r3k2r/8/8/8/8/8/8/R3K2R b KQkq - 0 1', 'e8c8')).toBe('O-O-O');
    expect(sanFor('5k2/8/8/8/8/8/8/4K2R w K - 0 1', 'e1g1')).toBe('O-O+');
  });
  it('writes mate', () => {
    expect(sanFor('6k1/5ppp/8/8/8/8/8/R5K1 w - - 0 1', 'a1a8')).toBe('Ta8#');
  });
});

describe('chess public state', () => {
  it('drops history and keeps everything else', () => {
    const state = playAll(initialBoard(), ['e2e4', 'e7e5']);
    const view = publicChess(state);
    expect('history' in view).toBe(false);
    expect(view.board).toBe(state.board);
    expect(view.turn).toBe(state.turn);
    expect(view.castling).toBe(state.castling);
    expect(view.ep).toBe(state.ep);
    expect(view.last).toBe('e7e5');
    expect(view.outcome).toBeNull();
    expect(view.check).toBe(false);
  });
  it('keeps the state plain JSON', () => {
    let state = initialBoard();
    expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    for (const uci of ['e2e4', 'd7d5', 'e4d5', 'g8f6']) {
      state = play(state, uci);
      expect(JSON.parse(JSON.stringify(state))).toEqual(state);
    }
    const ended = playAll(initialBoard(), ['f2f3', 'e7e5', 'g2g4', 'd8h4']);
    expect(JSON.parse(JSON.stringify(ended))).toEqual(ended);
  });
});
