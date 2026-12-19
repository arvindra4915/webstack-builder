export interface SqlPreparedStatement {
  bind(...params: unknown[]): SqlPreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[] }>;
  run(): Promise<{ success: boolean; meta?: { changes?: number; last_row_id?: number } }>;
}

export interface SqlDbAdapter {
  prepare(sql: string): SqlPreparedStatement;
  exec(sql: string): Promise<unknown>;
  batch(statements: SqlPreparedStatement[]): Promise<Array<{ success: boolean; results?: unknown[]; meta?: { changes?: number } }>>;
}

export function createNodeSqliteAdapter(dbFilePath: string): SqlDbAdapter;
