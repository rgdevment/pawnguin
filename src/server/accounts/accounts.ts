import { DurableObject } from 'cloudflare:workers';
import { CountingSql, type Written } from '../storage';
import { sessionKey } from './session';

interface AccountRow extends Record<string, SqlStorageValue> {
  code_hash: string;
}

export class Accounts extends DurableObject {
  private readonly db: CountingSql;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS accounts (handle TEXT PRIMARY KEY, code_hash TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID',
    );
    this.db = new CountingSql(ctx.storage.sql);
  }

  create(handle: string, codeHash: string): Written<boolean> {
    if (this.db.one('SELECT 1 AS found FROM accounts WHERE handle = ?', handle)) return { value: false, written: 0 };
    const written = this.db.run('INSERT INTO accounts (handle, code_hash, created_at) VALUES (?, ?, ?)', handle, codeHash, Date.now());
    return { value: true, written };
  }

  matches(handle: string, codeHash: string): boolean {
    return this.codeHash(handle) === codeHash;
  }

  // Asking again after a lost answer succeeds without writing, as long as nobody changed the code since.
  changeCode(handle: string, currentHash: string, nextHash: string): Written<boolean> {
    const written = this.db.run('UPDATE accounts SET code_hash = ? WHERE handle = ? AND code_hash = ?', nextHash, handle, currentHash);
    return { value: written > 0 || this.matches(handle, nextHash), written };
  }

  async isSessionOpen(handle: string, key: string): Promise<boolean> {
    const codeHash = this.codeHash(handle);
    return codeHash !== undefined && (await sessionKey(codeHash)) === key;
  }

  private codeHash(handle: string): string | undefined {
    return this.db.one<AccountRow>('SELECT code_hash FROM accounts WHERE handle = ?', handle)?.code_hash;
  }
}
