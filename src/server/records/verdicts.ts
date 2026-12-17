export type Verdict = 'ok' | 'suspect' | 'reject';

const SEVERITY: Record<Verdict, number> = { ok: 0, suspect: 1, reject: 2 };

export function worstVerdict(...verdicts: Verdict[]): Verdict {
  return verdicts.reduce((worst, v) => (SEVERITY[v] > SEVERITY[worst] ? v : worst), 'ok');
}
