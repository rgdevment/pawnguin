import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makePersistDir, removeDir, type TestWorker } from './helpers';
import { apiFor, startRankingWorker, uniqueId, type Api } from './ranking-helpers';

const ACCOUNT_CREATE_BUDGET = 1;
const IMPROVING_ATTEMPT_BUDGET = 1;
const NON_IMPROVING_ATTEMPT_BUDGET = 0;
const DUPLICATE_HOOK_BUDGET = 0;
const REJECT_BUDGET = 0;
const NEW_REPORT_ROWS = 1;
const REPEATED_REPORT_ROWS = 0;
const SIGN_IN_ROWS = 0;
const CODE_OFFER_ROWS = 0;
const CODE_CONFIRM_ROWS = 1;
const REPEATED_CONFIRM_ROWS = 0;
const REVIEW_DECISION_BUDGET = 1;

let tw: TestWorker;
let api: Api;
let dir: string;

beforeAll(async () => {
  dir = makePersistDir();
  tw = await startRankingWorker(dir);
  api = apiFor(tw.origin);
});

afterAll(async () => {
  await tw?.stop();
  removeDir(dir);
});

async function player() {
  const acct = await api.newAccount(uniqueId('w'));
  return { ...acct, ticket: await api.ticket(acct.cookie, 'knight-tour') };
}

describe('SQLite rows written per operation', () => {
  it('measures the header so a missing counter cannot pass', async () => {
    const acct = await api.newAccount(uniqueId('h'));
    expect(Number.isInteger(acct.rows)).toBe(true);
  });

  it('account creation stays within budget', async () => {
    const acct = await api.newAccount(uniqueId('a'));
    expect(acct.rows).toBeLessThanOrEqual(ACCOUNT_CREATE_BUDGET);
    expect(acct.rows).toBeGreaterThan(0);
  });

  it('a ranked attempt that improves the record stays within budget', async () => {
    const p = await player();
    const first = await api.finish({ ticket: p.ticket, result: { won: true, timeMs: 20_000 } });
    expect(first.rows).toBeLessThanOrEqual(IMPROVING_ATTEMPT_BUDGET);
    expect(first.rows).toBeGreaterThan(0);
    const better = await api.finish({ ticket: await api.ticket(p.cookie, 'knight-tour'), result: { won: true, timeMs: 10_000 } });
    expect(better.rows).toBeLessThanOrEqual(IMPROVING_ATTEMPT_BUDGET);
    expect(better.rows).toBeGreaterThan(0);
  });

  it('an attempt that does not improve writes nothing', async () => {
    const p = await player();
    await api.finish({ ticket: p.ticket, result: { won: true, timeMs: 10_000 } });
    const worse = await api.finish({ ticket: await api.ticket(p.cookie, 'knight-tour'), result: { won: true, timeMs: 30_000 } });
    expect(worse.rows).toBeLessThanOrEqual(NON_IMPROVING_ATTEMPT_BUDGET);
    const equal = await api.finish({ ticket: await api.ticket(p.cookie, 'knight-tour'), result: { won: true, timeMs: 10_000 } });
    expect(equal.rows).toBeLessThanOrEqual(NON_IMPROVING_ATTEMPT_BUDGET);
  });

  it('a duplicate hook call for the same attempt writes nothing', async () => {
    const p = await player();
    const attemptId = uniqueId('dup');
    await api.finish({ ticket: p.ticket, attemptId });
    const again = await api.finish({ ticket: p.ticket, attemptId });
    expect(again.rows).toBeLessThanOrEqual(DUPLICATE_HOOK_BUDGET);
  });

  it('a reject verdict writes nothing', async () => {
    const p = await player();
    const rejected = await api.finish({ ticket: p.ticket, verdict: 'reject' });
    expect(rejected.rows).toBeLessThanOrEqual(REJECT_BUDGET);
  });

  it('each new report writes one row, also the one that hides, and a repeat none', async () => {
    const author = await player();
    await api.finish({ ticket: author.ticket });
    for (let i = 0; i < 3; i++) {
      const [report] = await api.reportByMany('knight-tour-8', author.handle, 1);
      expect(report!.rows).toBe(NEW_REPORT_ROWS);
      expect(report!.hidden).toBe(i === 2);
      const repeat = await api.report('knight-tour-8', report!.cookie, author.handle);
      expect(repeat.rows).toBe(REPEATED_REPORT_ROWS);
    }
  });

  it('signing in writes nothing', async () => {
    const account = await api.newAccount(uniqueId('s'));
    for (let i = 0; i < 2; i++) expect((await api.login(account.handle, account.code)).rows).toBe(SIGN_IN_ROWS);
  });

  it('changing the code writes one row, only on the first confirmation', async () => {
    const account = await api.newAccount(uniqueId('c'));
    const offer = await api.startCodeChange(account.cookie, account.code);
    expect(offer.rows).toBe(CODE_OFFER_ROWS);
    const first = await api.confirmCodeChange(account.cookie, offer.proof);
    expect(first.rows).toBe(CODE_CONFIRM_ROWS);
    expect((await api.confirmCodeChange(first.cookie, offer.proof)).rows).toBe(REPEATED_CONFIRM_ROWS);
    expect((await api.confirmCodeChange(account.cookie, offer.proof)).rows).toBe(REPEATED_CONFIRM_ROWS);
  });

  it('a review decision stays within budget', async () => {
    const author = await player();
    const attemptId = uniqueId('a');
    await api.finish({ ticket: author.ticket, verdict: 'suspect', attemptId });
    const approve = await api.decide('knight-tour-8', author.handle, 'pending', true);
    expect(approve.rows).toBeLessThanOrEqual(REVIEW_DECISION_BUDGET);
    expect(approve.rows).toBeGreaterThan(0);
    const remove = await api.decide('knight-tour-8', author.handle, 'public', false, attemptId);
    expect(remove.rows).toBeGreaterThan(0);
    expect(remove.rows).toBeLessThanOrEqual(REVIEW_DECISION_BUDGET);
  });
});
