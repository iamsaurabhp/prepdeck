// The local equivalent of the subset of D1 used by src/api.js.
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function openDatabase(filename, migrations = join(import.meta.dirname, '..', 'migrations')) {
  const sqlite = new DatabaseSync(filename);
  try {
    sqlite.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    sqlite.exec('BEGIN IMMEDIATE');
    sqlite.exec('CREATE TABLE IF NOT EXISTS _local_migrations (name TEXT PRIMARY KEY, digest TEXT NOT NULL)');
    const names = readdirSync(migrations).filter(name => name.endsWith('.sql')).sort();
    if (!names.length) throw new Error('No database migrations found.');
    for (const name of names) {
      const sql = readFileSync(join(migrations, name), 'utf8').replaceAll('\r\n', '\n');
      const digest = createHash('sha256').update(sql).digest('hex');
      const prior = sqlite.prepare('SELECT digest FROM _local_migrations WHERE name=?').get(name);
      if (prior) {
        if (prior.digest !== digest) throw new Error('Migration was modified after use: ' + name);
        continue;
      }
      sqlite.exec(sql);
      sqlite.prepare('INSERT INTO _local_migrations VALUES (?,?)').run(name, digest);
    }
    sqlite.exec('COMMIT');
  } catch (error) {
    if (sqlite.isTransaction) sqlite.exec('ROLLBACK');
    sqlite.close();
    throw error;
  }

  function prepare(sql, values = []) {
    return {
      bind(...params) {
        return prepare(sql, params.map(v => v instanceof ArrayBuffer ? new Uint8Array(v) : v));
      },
      async first(column) {
        const row = sqlite.prepare(sql).get(...values);
        return row === undefined ? null : column === undefined ? row : row[column];
      },
      async all() {
        return { success: true, results: sqlite.prepare(sql).all(...values) };
      },
      async run() {
        const { changes, lastInsertRowid } = sqlite.prepare(sql).run(...values);
        return { success: true, results: [], meta: { changes, last_row_id: lastInsertRowid } };
      },
    };
  }
  return { prepare, close: () => sqlite.close() };
}
