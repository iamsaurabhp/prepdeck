import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, unlinkSync, rmdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDatabase } from '../scripts/d1-local.mjs'
import { api } from '../src/api.js'

const origin = 'https://study.example'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
const imageUrl = '/api/images/beb9dfc1-2b05-48c7-b896-4fd667872320'

function service(t, db = openDatabase(':memory:')) {
  t.after(() => db.close())
  const send = (path, user = 'alice', options = {}) => api(new Request(origin + path, options), { DB: db }, user)
  const put = (name, version, value, user) => send('/api/state/' + name, user, {
    method: 'PUT', headers: { 'Content-Type': 'application/json; charset=utf-8', Origin: origin },
    body: JSON.stringify({ version, value })
  })
  const upload = (type, bytes, user) => send(imageUrl, user, {
    method: 'PUT', headers: { 'Content-Type': type }, body: bytes
  })
  const read = async (path = '/api/state', user) => {
    const response = await send(path, user)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('Cache-Control'), /no-store/)
    return (await response.json()).records
  }
  return { send, put, upload, read }
}

test('attempt changes persist on disk after closing and reopening the database', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'quiz-storage-test-'))
  const file = join(folder, 'state.db')
  const attempt = { status: 'active', picks: { q1: ['B', 'C'] }, flags: ['q2'] }
  try {
    const db = openDatabase(file)
    try {
      const { put } = service({ after() {} }, db)
      const response = await put('attempt/mock-1', 0, attempt)
      assert.equal(response.status, 200)
      const { record } = await response.json()
      assert.equal(record.version, 1)
      assert.ok(Number.isSafeInteger(record.updatedAt))
      assert.deepEqual(record.value, attempt)
    } finally { db.close() }
    const check = new DatabaseSync(file, { readOnly: true })
    try { assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check, 'ok') }
    finally { check.close() }
    const reopened = openDatabase(file)
    try {
      const { read } = service({ after() {} }, reopened)
      assert.deepEqual((await read())[0].value, attempt)
    } finally { reopened.close() }
  } finally {
    for (const item of [file, file + '-shm', file + '-wal']) if (existsSync(item)) unlinkSync(item)
    rmdirSync(folder)
  }
})

test('owner attempts retain pauses and reject malformed timing without overwriting the saved record', async t => {
  const { read, put } = service(t)
  const path = 'attempt/timed'
  const a = { mode:'mock', createdAt:1000, deadline:61000, updatedAt:3000, score:null, finishedAt:null,
    timing:{ canPause:true, overtime:true, pausedMs:500, pausedAt:2500 } }
  assert.equal((await put(path, 0, a)).status, 200)
  for (const timing of [
    { ...a.timing, pausedMs:-10 }, { ...a.timing, pausedAt:'soon' },
    { ...a.timing, canPause:false }, { ...a.timing, overtime:'true' }
  ]) assert.equal((await put(path, 1, { ...a,timing })).status, 400)
  const [record] = await read()
  assert.equal(record.version, 1)
  assert.deepEqual(record.value, a)
  assert.equal((await put(path, 1, null)).status, 200)
})

test('a single concurrent update wins, stale clients see the current row, tombstones prevent stale creation', async t => {
  const { put, read } = service(t)
  const path = 'question/aib-c01-01-q013'
  const history = '/api/versions/' + path
  const first = (await (await put(path, 0, { n: 1 })).json()).record
  const results = await Promise.all([put(path, 1, { n: 2 }), put(path, 1, { n: 3 })])
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409])
  const winner = (await results.find(r => r.ok).json()).record
  const stale = await results.find(r => !r.ok).json()
  assert.ok(stale.error)
  assert.deepEqual(stale.record, winner)
  assert.equal(winner.version, 2)
  assert.ok(winner.updatedAt > first.updatedAt)
  assert.deepEqual(await read(history), [winner, first])
  const tombstone = (await (await put(path, 2, null)).json()).record
  assert.equal(tombstone.version, 3)
  assert.equal(tombstone.value, null)
  assert.deepEqual(await read(), [tombstone])
  assert.equal((await put(path, 0, { n: 'stale' })).status, 409)
  assert.equal((await put(path, 3, { n: 'restored' })).status, 200)
  assert.deepEqual((await read(history)).map(r => r.version), [4, 3, 2, 1])
  const absent = await put('question/not-created', 3, {})
  assert.equal(absent.status, 409)
  assert.equal((await absent.json()).record, null)
})

test('current state, conflicting writes and histories never cross accounts', async t => {
  const { put, read, send } = service(t)
  for (const kind of ['attempt', 'settings', 'bookmark', 'course', 'test',
    'question', 'revision', 'image', 'archive', 'profile']) {
    const path = kind + '/my%3Aitem'
    assert.equal((await put(path, 0, { owner: 'alice' })).status, 200)
    const stale = await put(path, 1, {}, 'bob')
    assert.equal(stale.status, 409)
    assert.equal((await stale.json()).record, null)
    if (['course', 'test', 'question'].includes(kind)) {
      assert.deepEqual(await read('/api/versions/' + path, 'bob'), [])
      assert.equal((await read('/api/versions/' + path)).length, 1)
    } else {
      assert.equal((await send('/api/versions/' + path)).status, 400)
    }
  }
  assert.deepEqual(await read('/api/state?user_id=alice', 'bob'), [])
  assert.equal((await put('test/my:item', 0, { owner: 'bob' }, 'bob')).status, 200)
  const records = await read()
  assert.equal(records.length, 10)
  assert.ok(records.every(r => r.id === 'my:item' && r.value.owner === 'alice' && !('user_id' in r)))
  assert.equal((await read('/api/state', 'bob'))[0].value.owner, 'bob')
})

test('immutable images are scoped to the account and not embedded in state', async t => {
  const { upload, send, read } = service(t)
  assert.equal((await upload('image/png', gif)).status, 415)
  assert.equal((await upload('image/svg+xml', '<svg/>')).status, 415)
  assert.equal((await upload('image/png', Buffer.alloc(900 * 1024 + 1))).status, 413)
  const accepted = await upload('image/png', png)
  assert.equal(accepted.status, 201)
  assert.equal((await accepted.json()).url, imageUrl)
  assert.equal((await upload('image/gif', gif)).status, 409)
  assert.equal((await send(imageUrl, 'bob')).status, 404)
  assert.equal((await upload('image/gif', gif, 'bob')).status, 201)
  const response = await send(imageUrl)
  assert.equal(response.headers.get('Content-Type'), 'image/png')
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), png)
  assert.deepEqual(Buffer.from(await (await send(imageUrl, 'bob')).arrayBuffer()), gif)
  assert.deepEqual(await read(), [])
  assert.equal((await send('/api/images/invalid')).status, 400)
})

test('bad bodies, oversized objects and unauthorized requests do not write records', async t => {
  const { send, put, read } = service(t)
  assert.equal((await send('/api/state', null)).status, 401)
  assert.equal((await send('/api/state', '')).status, 401)
  assert.equal((await send('/api/state', 'alice', { headers: { Origin: 'https://other.example' } })).status, 403)
  assert.equal((await send('/api/state', 'alice', { method: 'POST' })).status, 405)
  assert.equal((await put('unknown/x', 0, {})).status, 400)
  assert.equal((await put('attempt/x%2Fy', 0, {})).status, 400)
  assert.equal((await put('attempt/%XY', 0, {})).status, 400)
  assert.equal((await put('attempt/x', 0, { title: 'ø'.repeat(524288) })).status, 413)
  assert.equal((await put('attempt/x', 0, { title: 'a'.repeat(1100000) })).status, 413)
  for (const val of [1, false, [], 'text', undefined]) {
    assert.equal((await put('attempt/x', 0, val)).status, 400)
  }
  for (const version of [1.5, '0', -1, undefined]) {
    assert.equal((await put('attempt/x', version, {})).status, 400)
  }
  const invalid = await send('/api/state/attempt/x', 'alice', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{'
  })
  assert.equal(invalid.status, 400)
  assert.deepEqual(await read(), [])
})
