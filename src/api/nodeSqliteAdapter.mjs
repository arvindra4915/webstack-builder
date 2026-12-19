import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function wrapStatement(db, sql, boundArgs = []) {
  return {
    _sql: sql,
    _args: boundArgs,
    bind(...params) {
      return wrapStatement(db, sql, params);
    },
    async first(colName) {
      const stmt = db.prepare(sql);
      const row = stmt.get(...boundArgs);
      if (row === undefined) return null;
      if (colName !== undefined) return row[colName] ?? null;
      return row;
    },
    async all() {
      const stmt = db.prepare(sql);
      const results = stmt.all(...boundArgs);
      return { success: true, results };
    },
    async run() {
      const stmt = db.prepare(sql);
      const info = stmt.run(...boundArgs);
      return {
        success: true,
        meta: {
          changes: Number(info?.changes ?? 0),
          last_row_id: Number(info?.lastInsertRowid ?? 0),
        },
      };
    },
  };
}

/**
 * Wraps Node 22's built-in `node:sqlite` DatabaseSync into the Cloudflare D1 adapter API
 * so local development (`vite` dev) and `node server.mjs` share the exact same D1 backend logic.
 */
export function createNodeSqliteAdapter(dbFilePath) {
  const resolved = path.resolve(dbFilePath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const sqlite = new DatabaseSync(resolved);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA busy_timeout = 5000;');

  return {
    prepare(sql) {
      return wrapStatement(sqlite, sql, []);
    },
    async exec(sql) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    async batch(statements) {
      const results = [];
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        for (const stmt of statements) {
          const prepared = sqlite.prepare(stmt._sql);
          const args = stmt._args ?? [];
          const upper = stmt._sql.trimStart().toUpperCase();
          if (upper.startsWith('SELECT') || upper.startsWith('WITH')) {
            const rows = prepared.all(...args);
            results.push({ success: true, results: rows });
          } else {
            const info = prepared.run(...args);
            results.push({
              success: true,
              results: [],
              meta: {
                changes: Number(info?.changes ?? 0),
                last_row_id: Number(info?.lastInsertRowid ?? 0),
              },
            });
          }
        }
        sqlite.exec('COMMIT');
        return results;
      } catch (err) {
        try {
          sqlite.exec('ROLLBACK');
        } catch {
          // ignore rollback error
        }
        throw err;
      }
    },
  };
}
