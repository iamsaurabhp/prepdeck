import { DatabaseSync } from 'node:sqlite';
import { lstatSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openDatabase } from './d1-local.mjs';

const restore = [
  'Restore a Prepdeck snapshot',
  '',
  '1. Close the quiz tabs and run Stop Quiz.cmd. Wait until the server stops.',
  '2. Open the data folder one level above this backups folder (normally .local).',
  '3. Move results.sqlite and any results.sqlite-wal, results.sqlite-shm or',
  '   results.sqlite-journal files together into a new, empty safety folder.',
  '4. Copy the dated snapshot you want from backups into the data folder.',
  '   Rename the copy to results.sqlite. Keep the original snapshot here.',
  '5. Run Start Quiz.cmd and check History before continuing.',
  '',
  'Snapshots contain your local progress, edits and uploaded images.',
  'Keep the separate Mock Test Bank folder. Copy both to another drive',
  'for protection against disk loss. A snapshot does not restore cloud data.',
  '',
].join('\r\n');

function verify(path) {
  const file = lstatSync(path);
  if (!file.isFile() || !file.size) throw new Error('Expected a nonempty SQLite file.');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const check = db.prepare('PRAGMA integrity_check').all();
    if (check.length !== 1 || check[0].integrity_check !== 'ok' ||
        db.prepare('PRAGMA foreign_key_check').get()) throw new Error('SQLite verification failed.');
  } finally { db.close(); }
}

// A local calendar day follows the learner's time zone rather than midnight UTC.
export function dailySnapshot(data, now = new Date()) {
  const source = join(data, 'results.sqlite');
  const info = lstatSync(source, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile()) throw new Error('Expected a regular results.sqlite file.');
  if (!info.size) return null;
  const folder = join(data, 'backups');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw new Error('Expected a regular backups directory.');
  try { writeFileSync(join(folder, 'RESTORE.txt'), restore, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(n => String(n).padStart(2, '0')).join('-');
  const target = join(folder, 'results-' + day + '.sqlite');
  if (lstatSync(target, { throwIfNoEntry: false })) {
    try { verify(target); }
    catch (cause) {
      throw new Error('Could not verify ' + target + '. Keep it under another name and start again.', { cause });
    }
    return target;
  }

  // VACUUM INTO reads a consistent snapshot including committed WAL entries,
  // producing one independent database with no companion files to copy.
  const staged = join(folder, '.pending-' + randomUUID());
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('VACUUM INTO ?').run(staged);
  } finally { db.close(); }
  verify(staged);
  // Another launcher may have finished during the copy.
  if (lstatSync(target, { throwIfNoEntry: false })) verify(target);
  else renameSync(staged, target);
  return target;
}

export function openLocalDatabase(data, migrations) {
  dailySnapshot(data);
  return openDatabase(join(data, 'results.sqlite'), migrations);
}
