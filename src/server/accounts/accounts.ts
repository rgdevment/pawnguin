import { DurableObject } from 'cloudflare:workers';
import { CountingSql, type Written } from '../storage';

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
    return this.db.one<AccountRow>('SELECT code_hash FROM accounts WHERE handle = ?', handle)?.code_hash === codeHash;
  }
}
