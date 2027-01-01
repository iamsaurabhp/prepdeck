import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dailySnapshot, openLocalDatabase } from '../scripts/db-backup.mjs'

function temporaryRoot(t) {
  const parent = realpathSync.native(tmpdir())
  const root = mkdtempSync(join(parent, 'prepdeck-snapshot-'))
  const created = lstatSync(root, { bigint: true })
  t.after(() => {
    const current = lstatSync(root, { bigint: true })
    assert.equal(dirname(root), parent)
    assert.match(basename(root), /^prepdeck-snapshot-[A-Za-z0-9]{6}$/)
    assert.ok(current.isDirectory() && !current.isSymbolicLink())
    assert.equal(realpathSync.native(root), root)
    assert.ok(current.dev === created.dev && current.ino === created.ino && current.birthtimeNs === created.birthtimeNs)
    rmSync(root, { recursive: true, maxRetries: 5 })
  })
  return root
}

const firstDay = () => new Date(2026, 11, 31, 23, 59)
const nextDay = () => new Date(2027, 0, 1, 0, 1)

test('first launch creates a working database without an empty backup', t => {
  const data = temporaryRoot(t)
  assert.equal(dailySnapshot(data), null)
  const db = openLocalDatabase(data)
  db.close()
  assert.ok(existsSync(join(data, 'results.sqlite')))
  assert.ok(!existsSync(join(data, 'backups')))
})

test('snapshots capture committed WAL writes and preserve one restorable file per local day', t => {
  const data = temporaryRoot(t)
  const folder = join(data, 'backups')
  const live = new DatabaseSync(join(data, 'results.sqlite'))
  try {
    live.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE results(id INTEGER PRIMARY KEY, picture BLOB); INSERT INTO results VALUES (1,x'00abff')")
    assert.ok(existsSync(join(data, 'results.sqlite-wal')))
    live.exec('BEGIN IMMEDIATE; INSERT INTO results VALUES (2,NULL)')
    const first = dailySnapshot(data, firstDay())
    assert.equal(first, join(folder, 'results-2026-12-31.sqlite'))
    const original = readFileSync(first)
    live.exec('COMMIT')
    assert.equal(dailySnapshot(data, firstDay()), first)
    assert.deepEqual(readFileSync(first), original)
    const second = dailySnapshot(data, nextDay())
    assert.equal(second, join(folder, 'results-2027-01-01.sqlite'))
    assert.deepEqual(readdirSync(folder).sort(), ['RESTORE.txt', 'results-2026-12-31.sqlite', 'results-2027-01-01.sqlite'])
    assert.match(readFileSync(join(folder, 'RESTORE.txt'), 'utf8'), /Stop Quiz\.cmd/)
    for (const [source, count] of [[first, 1], [second, 2]]) {
      const restored = join(temporaryRoot(t), 'results.sqlite')
      copyFileSync(source, restored)
      const db = new DatabaseSync(restored, { readOnly: true })
      try {
        assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
        assert.equal(db.prepare('SELECT count(*) AS n FROM results').get().n, count)
        assert.equal(db.prepare('SELECT hex(picture) AS hex FROM results WHERE id=1').get().hex, '00ABFF')
      } finally { db.close() }
    }
  } finally { live.close() }
})

test('the first launch with an existing database snapshots the schema before migration', async t => {
  const data = temporaryRoot(t)
  const migrations = join(data, 'migrations')
  mkdirSync(migrations)
  const db = new DatabaseSync(join(data, 'results.sqlite'))
  db.exec('CREATE TABLE earlier (n INTEGER); INSERT INTO earlier VALUES (25)')
  db.close()
  writeFileSync(join(migrations, '0001.sql'), 'ALTER TABLE earlier RENAME TO upgraded;')
  const current = openLocalDatabase(data, migrations)
  try {
    assert.equal((await current.prepare('SELECT n FROM upgraded').first()).n, 25)
  } finally { current.close() }
  const folder = join(data, 'backups')
  const snapshot = new DatabaseSync(join(folder, readdirSync(folder).find(name => name.endsWith('.sqlite'))), { readOnly: true })
  try {
    assert.equal(snapshot.prepare('SELECT n FROM earlier').get().n, 25)
    assert.equal(snapshot.prepare("SELECT name FROM sqlite_master WHERE name='_local_migrations'").get(), undefined)
  } finally { snapshot.close() }
})

test('a damaged existing backup is preserved and an invalid candidate is never published', t => {
  const data = temporaryRoot(t)
  const folder = join(data, 'backups')
  mkdirSync(folder)
  const existing = join(folder, 'results-2026-12-31.sqlite')
  writeFileSync(existing, 'existing invalid file')
  const live = new DatabaseSync(join(data, 'results.sqlite'))
  live.exec('PRAGMA foreign_keys=OFF; CREATE TABLE owner (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER REFERENCES owner(id)); INSERT INTO child VALUES(1)')
  live.close()
  assert.throws(() => dailySnapshot(data, firstDay()), /Could not verify/)
  assert.equal(readFileSync(existing, 'utf8'), 'existing invalid file')
  assert.throws(() => dailySnapshot(data, nextDay()), /verification failed/)
  assert.equal(existsSync(join(folder, 'results-2027-01-01.sqlite')), false)
})
