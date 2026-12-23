import { DurableObject } from 'cloudflare:workers';
import { CountingSql, type Written } from '../storage';
import { compareMarks, isBetter, type Mark } from '../../shared/boards';
import type { Verdict } from './verdicts';

export type PublicState = 'ok' | 'reported' | 'approved';

export interface StoredMark extends Mark {
  at: number;
  attemptId: string | null;
}

export interface FinishInput {
  handle: string;
  attemptId: string;
  mark: Mark;
  verdict: Verdict;
  ranked: boolean;
  nonce: string;
  at: number;
}

export interface RankingEntry extends Mark {
  rank: number;
  handle: string;
  at: number;
}

export interface MyRecords {
  personal: StoredMark | null;
  public: (StoredMark & { state: PublicState }) | null;
  rank: number | null;
  inReview: boolean;
  pendingAt: number | null;
  pendingAttemptId: string | null;
}

export interface ReviewItem {
  handle: string;
  public: (StoredMark & { state: PublicState }) | null;
  pending: StoredMark | null;
}

interface BestRow extends Record<string, SqlStorageValue> {
  handle: string;
  personal: string | null;
  pub_won: number | null;
  pub_score: number | null;
  pub_time: number | null;
  pub_attempt: string | null;
  pub_at: number | null;
  pub_state: string | null;
  pending: string | null;
  last_ticket: string | null;
  reporters: string | null;
}

interface TicketUse {
  nonce: string;
  attemptId: string;
}

interface Best {
  handle: string;
  personal: StoredMark | null;
  public: (StoredMark & { state: PublicState }) | null;
  pending: StoredMark | null;
  lastTicket: TicketUse | null;
  reporters: string[];
}

export const REPORTS_TO_HIDE = 3;
const TOP_LIMIT = 10;
const VISIBLE: readonly PublicState[] = ['ok', 'approved'];
const NONCE_TTL_MS = 30 * 60 * 1000;

export class Leaderboard extends DurableObject {
  private readonly db: CountingSql;
  private top: RankingEntry[] | null = null;
  private readonly nonces = new Map<string, { attemptId: string; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS bests (
        handle TEXT PRIMARY KEY,
        personal TEXT,
        pub_won INTEGER,
        pub_score INTEGER,
        pub_time INTEGER,
        pub_attempt TEXT,
        pub_at INTEGER,
        pub_state TEXT,
        pending TEXT,
        last_ticket TEXT,
        reporters TEXT
      ) WITHOUT ROWID
    `);
    this.db = new CountingSql(ctx.storage.sql);
  }

  finish(input: FinishInput): Written<boolean> {
    if (input.verdict === 'reject') return { value: false, written: 0 };
    const before = this.load(input.handle);
    const ranked = input.ranked && !usedByAnotherAttempt(before.lastTicket, input);
    const next = structuredClone(before);
    const mark: StoredMark = { ...input.mark, at: input.at, attemptId: input.attemptId };

    if (isBetter(mark, next.personal)) next.personal = mark;
    // A reported player stays hidden until the owner decides, so a better mark waits too.
    const held = input.verdict === 'suspect' || next.public?.state === 'reported';
    if (ranked && !held && isBetter(mark, next.public)) {
      next.public = { ...mark, state: 'ok' };
      if (next.pending && !isBetter(next.pending, next.public)) next.pending = null;
    }
    if (ranked && held && isBetter(mark, next.public) && isBetter(mark, next.pending)) next.pending = mark;
    // The ticket rides along only on a row that changes anyway, so tracking it costs no extra write.
    if (ranked && !sameRecords(before, next)) next.lastTicket = { nonce: input.nonce, attemptId: input.attemptId };
    return this.save(before, next);
  }

  claim(handle: string, marks: StoredMark[]): Written<boolean> {
    const before = this.load(handle);
    const next = structuredClone(before);
    for (const mark of marks) if (isBetter(mark, next.personal)) next.personal = { ...mark, attemptId: null };
    return this.save(before, next);
  }

  ranking(): RankingEntry[] {
    return this.standings().slice(0, TOP_LIMIT);
  }

  private standings(): RankingEntry[] {
    if (!this.top) {
      const rows = this.db.all<BestRow>("SELECT * FROM bests WHERE pub_state IN ('ok', 'approved')");
      this.top = rows
        .map(toBest)
        .flatMap((b) => (b.public && VISIBLE.includes(b.public.state) ? [{ handle: b.handle, ...b.public }] : []))
        .sort((a, b) => compareMarks(a, b) || a.at - b.at)
        .map((entry, i) => ({ rank: i + 1, handle: entry.handle, won: entry.won, score: entry.score, timeMs: entry.timeMs, at: entry.at }));
    }
    return this.top;
  }

  mine(handle: string): MyRecords {
    const best = this.load(handle);
    const rank = this.standings().find((entry) => entry.handle === handle)?.rank ?? null;
    return {
      personal: best.personal,
      public: best.public,
      rank,
      inReview: best.pending !== null || best.public?.state === 'reported',
      pendingAt: best.pending?.at ?? null,
      pendingAttemptId: best.pending?.attemptId ?? null,
    };
  }

  /** Counts one report per account; `value` tells whether the record is hidden, not whether this report counted. */
  report(handle: string, reporter: string): Written<boolean> {
    const before = this.load(handle);
    const next = structuredClone(before);
    if (next.public?.state === 'ok' && reporter !== handle && !next.reporters.includes(reporter)) {
      next.reporters.push(reporter);
      if (next.reporters.length >= REPORTS_TO_HIDE) next.public.state = 'reported';
    }
    const { written } = this.save(before, next);
    return { value: next.public?.state === 'reported', written };
  }

  reviews(): ReviewItem[] {
    return this.db
      .all<BestRow>("SELECT * FROM bests WHERE pub_state = 'reported' OR pending IS NOT NULL")
      .map(toBest)
      .map(({ handle, public: pub, pending }) => ({ handle, public: pub, pending }));
  }

  review(handle: string, target: 'public' | 'pending', attemptId: string, approve: boolean): Written<boolean> {
    const before = this.load(handle);
    // The mark may have changed since the owner opened the list.
    if (before[target]?.attemptId !== attemptId) return { value: false, written: 0 };
    const next = structuredClone(before);
    if (target === 'public' && next.public) next.public = approve ? { ...next.public, state: 'approved' } : null;
    if (target === 'pending' && next.pending) {
      if (approve && isBetter(next.pending, next.public)) next.public = { ...next.pending, state: 'approved' };
      next.pending = null;
    }
    if (JSON.stringify(before.public) !== JSON.stringify(next.public)) next.reporters = [];
    return this.save(before, next);
  }

  claimNonce(nonce: string, attemptId: string, now: number): boolean {
    for (const [key, used] of this.nonces) if (now - used.at > NONCE_TTL_MS) this.nonces.delete(key);
    const used = this.nonces.get(nonce);
    if (used) return used.attemptId === attemptId;
    this.nonces.set(nonce, { attemptId, at: now });
    return true;
  }

  private load(handle: string): Best {
    const row = this.db.one<BestRow>('SELECT * FROM bests WHERE handle = ?', handle);
    return row ? toBest(row) : { handle, personal: null, public: null, pending: null, lastTicket: null, reporters: [] };
  }

  private save(before: Best, next: Best): Written<boolean> {
    if (JSON.stringify(before) === JSON.stringify(next)) return { value: false, written: 0 };
    const pub = next.public;
    const written = this.db.run(
      `INSERT INTO bests (handle, personal, pub_won, pub_score, pub_time, pub_attempt, pub_at, pub_state, pending, last_ticket, reporters)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (handle) DO UPDATE SET personal = excluded.personal, pub_won = excluded.pub_won, pub_score = excluded.pub_score,
         pub_time = excluded.pub_time, pub_attempt = excluded.pub_attempt, pub_at = excluded.pub_at, pub_state = excluded.pub_state,
         pending = excluded.pending, last_ticket = excluded.last_ticket, reporters = excluded.reporters`,
      next.handle,
      next.personal ? JSON.stringify(next.personal) : null,
      pub ? Number(pub.won) : null,
      pub?.score ?? null,
      pub?.timeMs ?? null,
      pub?.attemptId ?? null,
      pub?.at ?? null,
      pub?.state ?? null,
      next.pending ? JSON.stringify(next.pending) : null,
      next.lastTicket ? JSON.stringify(next.lastTicket) : null,
      next.reporters.length > 0 ? JSON.stringify(next.reporters) : null,
    );
    if (JSON.stringify(before.public) !== JSON.stringify(next.public)) this.top = null;
    return { value: true, written };
  }
}

function toBest(row: BestRow): Best {
  const pub =
    row.pub_state !== null && row.pub_won !== null && row.pub_time !== null && row.pub_at !== null
      ? {
          won: row.pub_won === 1,
          score: row.pub_score,
          timeMs: row.pub_time,
          at: row.pub_at,
          attemptId: row.pub_attempt,
          state: row.pub_state as PublicState,
        }
      : null;
  return {
    handle: row.handle,
    personal: row.personal ? (JSON.parse(row.personal) as StoredMark) : null,
    public: pub,
    pending: row.pending ? (JSON.parse(row.pending) as StoredMark) : null,
    lastTicket: row.last_ticket ? (JSON.parse(row.last_ticket) as TicketUse) : null,
    reporters: row.reporters ? (JSON.parse(row.reporters) as string[]) : [],
  };
}

function usedByAnotherAttempt(last: TicketUse | null, input: FinishInput): boolean {
  return last !== null && last.nonce === input.nonce && last.attemptId !== input.attemptId;
}

function sameRecords(a: Best, b: Best): boolean {
  return JSON.stringify([a.personal, a.public, a.pending]) === JSON.stringify([b.personal, b.public, b.pending]);
}
