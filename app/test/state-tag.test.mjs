import { test } from 'node:test'
import assert from 'node:assert/strict'
import { basename, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { openLocalDatabase } from '../scripts/db-backup.mjs'
import { openDatabase } from '../scripts/d1-local.mjs'
import { api } from '../src/api.js'

function temporaryRoot(t) {
  const parent = realpathSync.native(tmpdir())
  const root = mkdtempSync(join(parent, 'prepdeck-state-tag-'))
  const created = lstatSync(root, { bigint: true })
  t.after(() => {
    const current = lstatSync(root, { bigint: true })
    assert.equal(dirname(root), parent)
    assert.match(basename(root), /^prepdeck-state-tag-[A-Za-z0-9]{6}$/)
    assert.ok(current.isDirectory() && !current.isSymbolicLink())
    assert.equal(realpathSync.native(root), root)
    assert.ok(current.dev === created.dev && current.ino === created.ino && current.birthtimeNs === created.birthtimeNs)
    rmSync(root, { recursive: true, maxRetries: 5 })
  })
  return root
}

const path = 'https://study.example/api/state'
const state = (DB, tag, owner='local') => api(new Request(path, {
  headers: tag ? { 'If-None-Match': tag } : {}
}), {DB}, owner)
const save = (DB, version, value, owner='local') => api(new Request(path+'/attempt/session-1', {
  method: 'PUT',
  headers: {'Content-Type':'application/json'},
  body: JSON.stringify({version, value})
}), {DB}, owner)

test('idle refresh reads a single indexed change marker without querying records', async t => {
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  const blank=await state(db)
  const initial=blank.headers.get('ETag')
  assert.ok(initial)
  assert.deepEqual(await blank.json(), {records:[]})
  assert.equal((await state(db, initial)).status,304)
  assert.equal((await save(db,0,{score:5})).status,200)
  const changed=await state(db,initial)
  const tag=changed.headers.get('ETag')
  assert.notEqual(tag,initial)
  assert.equal((await changed.json()).records[0].value.score,5)
  const queries=[]
  const tracked={prepare(sql){ queries.push(sql);return db.prepare(sql) }}
  const idle=await state(tracked,tag)
  assert.equal(idle.status,304)
  assert.equal(await idle.text(),'')
  assert.equal(idle.headers.get('ETag'),tag)
  assert.equal(queries.length,1)
  assert.match(queries[0],/FROM app_state_tags WHERE user_id = \?/)
  assert.doesNotMatch(queries[0],/app_records/)
})

test('accepted writes invalidate only their owner, including same-time updates and null deletions',async t=>{
  const db=openDatabase(':memory:')
  t.after(()=>db.close())
  t.mock.method(Date,'now',()=>1700000000000)
  await save(db,0,{score:10})
  const tag=(await state(db)).headers.get('ETag')
  await save(db,0,{score:3},'other')
  assert.equal((await state(db,tag,'other')).status,200)
  assert.equal((await state(db,tag)).status,304)
  assert.equal((await save(db,0,{score:88})).status,409)
  assert.equal((await state(db,tag)).status,304)
  await save(db,1,{score:11})
  const next=await state(db,tag)
  assert.equal(next.status,200)
  const second=next.headers.get('ETag')
  assert.notEqual(second,tag)
  assert.equal((await state(db,tag+', '+second)).status,304)
  await save(db,2,null)
  const deleted=await state(db,second)
  assert.equal(deleted.status,200)
  assert.equal((await deleted.json()).records[0].value,null)
  const third=deleted.headers.get('ETag')
  await db.prepare('DELETE FROM app_records WHERE user_id=?').bind('local').run()
  const gone=await state(db,third)
  assert.equal(gone.status,200)
  assert.deepEqual(await gone.json(),{records:[]})
  assert.notEqual(gone.headers.get('ETag'),third)
})

test('existing local installations pick up 0003 on start and keep their records and tag after restart', async t => {
  const folder=temporaryRoot(t)
  const older=join(folder,'old')
  mkdirSync(older)
  for(const name of ['0001.sql','0002.sql']){
    copyFileSync(join(import.meta.dirname,'..','migrations',name),join(older,name))
  }
  const before=openLocalDatabase(folder,older)
  try {
    await save(before,0,{score:17})
    await save(before,0,{score:21},'other')
    assert.equal(await before.prepare("SELECT name FROM sqlite_master WHERE name='app_state_tags'").first(),null)
  } finally { before.close() }
  const upgraded=openLocalDatabase(folder)
  let tag
  try {
    assert.equal((await upgraded.prepare("SELECT name FROM _local_migrations WHERE name='0003.sql'").first()).name,'0003.sql')
    const latest=await state(upgraded)
    tag=latest.headers.get('ETag')
    assert.equal((await latest.json()).records[0].value.score,17)
    assert.equal((await (await state(upgraded,tag,'other')).json()).records[0].value.score,21)
  } finally { upgraded.close() }
  const restarted=openLocalDatabase(folder)
  try {
    assert.equal((await state(restarted,tag)).status,304)
    assert.equal((await save(restarted,1,{score:22})).status,200)
    assert.equal((await state(restarted,tag)).status,200)
  } finally { restarted.close() }
})
