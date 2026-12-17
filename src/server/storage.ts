export interface Written<T> {
  value: T;
  written: number;
}

export class CountingSql {
  constructor(private readonly sql: SqlStorage) {}

  run(query: string, ...params: SqlStorageValue[]): number {
    const cursor = this.sql.exec(query, ...params);
    cursor.toArray();
    return cursor.rowsWritten;
  }

  all<T extends Record<string, SqlStorageValue>>(query: string, ...params: SqlStorageValue[]): T[] {
    return this.sql.exec<T>(query, ...params).toArray();
  }

  one<T extends Record<string, SqlStorageValue>>(query: string, ...params: SqlStorageValue[]): T | undefined {
    return this.all<T>(query, ...params)[0];
  }
}
