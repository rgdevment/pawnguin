const SHAPES: Record<string, string> = {
  p: '<circle cx="20" cy="13" r="5"/><path d="M14 31c0-7 3-10 6-12 3 2 6 5 6 12z"/><path d="M11 31h18v4H11z"/>',
  r: '<path d="M12 8h4v3h2.5V8h3v3H24V8h4v6l-3 3v14H15V17l-3-3z"/><path d="M10 31h20v4H10z"/>',
  n: '<path d="M12 31c0-7 4-10 6-14-3 1-5 0-6-2l7-8c3-1 7 0 9 4 2 5 2 12 0 20z"/><circle cx="22" cy="12" r="1.4" class="eye"/><path d="M10 31h20v4H10z"/>',
  b: '<circle cx="20" cy="7" r="2"/><ellipse cx="20" cy="17" rx="6" ry="8"/><path d="M18 13l4 4" fill="none"/><path d="M14 31c1-4 3-6 6-6s5 2 6 6z"/><path d="M10 31h20v4H10z"/>',
  q: '<path d="M9 12l4 13h14l4-13-6 6-5-10-5 10z"/><circle cx="9" cy="11" r="2"/><circle cx="20" cy="7" r="2"/><circle cx="31" cy="11" r="2"/><path d="M12 25h16l1 6H11z"/><path d="M10 31h20v4H10z"/>',
  k: '<path d="M19 3h2v4h3v2h-3v4h-2V9h-3V7h3z"/><path d="M12 17c0-3 4-4 8-4s8 1 8 4l-3 14H15z"/><path d="M10 31h20v4H10z"/>',
};

export const PIECE_NAMES: Record<string, string> = { p: 'peón', r: 'torre', n: 'caballo', b: 'alfil', q: 'dama', k: 'rey' };

export function pieceSvg(piece: string): string {
  const kind = piece.toLowerCase();
  const white = piece !== kind;
  const fill = white ? '#ffffff' : '#1c1d21';
  const stroke = white ? '#1c1d21' : '#ffffff';
  const shape = (SHAPES[kind] ?? '').replace('class="eye"', `fill="${stroke}"`);
  return `<svg viewBox="0 0 40 40" width="88%" height="88%" aria-hidden="true" fill="${fill}" stroke="${stroke}" stroke-width="1.5" stroke-linejoin="round">${shape}</svg>`;
}
