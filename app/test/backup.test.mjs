import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../scripts/d1-local.mjs'
import { api } from '../src/api.js'
import { importData } from '../web/backup.js'
import { store, loadAttempt, value } from '../web/data.js'

const origin = 'https://study.example'
const path = '/api/state/question/q'
const file = data => new Blob([JSON.stringify(data)], { type: 'application/json' })
function question(version, text) {
  return { kind: 'question', id: 'q', version, value: {
    id: 'q', testId: 't', added: true, domain: 'Example', prompt: [{ text }],
    options: ['A','B'].map(id => ({ id, body: [{ text: id }] })), key: ['A']
  } }
}
function attempt(version) {
  const id = 'attempt-' + version
  return { kind: 'attempt', id, version: 1, value: {
    id, courseId: 'course', title: 'Practice', testId: 't', mode: 'practice',
    ids: ['q'], revisions: { q: version }, position: 0, createdAt: 1, finishedAt: null,
    checked: [], flagged: [], answers: {}, score: null
  } }
}
function backup() {
  return { format: 'prepdeck-backup-v1', exportedAt: 1234, images: [],
    records: [question(9, 'Latest'), attempt(2), attempt(5), attempt(9)],
    history: [question(5, 'Middle'), question(2, 'Original')] }
}
function harness(t) {
  const DB = openDatabase(':memory:')
  const storage = new Map()
  store.rows.clear()
  store.catalog = { courses: [{ id: 'course', tests: [{ id: 't', questionCount: 0 }] }] }
  store.session = { user: { id: 'owner' } }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key)
  } })
  const dispatch = (url, init) => api(new Request(origin + url, init), { DB }, store.session.user.id)
  const edit = (version, value) => dispatch(path, {
    method: 'PUT', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ version, value })
  })
  const revisions = async () => (await (await dispatch('/api/versions/question/q')).json()).records
  let interruptAt, afterCommit
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === path && init.method === 'PUT' && JSON.parse(init.body).version === interruptAt) {
      interruptAt = undefined
      if (afterCommit) await dispatch(url, init)
      throw new Error('Connection interrupted')
    }
    return dispatch(url, init)
  })
  t.after(() => {
    DB.close()
    store.rows.clear()
    store.catalog = store.session = null
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  return { storage, edit, revisions, interrupt(version, lostReply = false) {
    interruptAt = version
    afterCommit = lostReply
  } }
}

test('restore validates all timing records before writing and preserves paused mocks and legacy attempts', async t => {
  const { revisions } = harness(t)
  const data = backup()
  const a = data.records[1].value
  const timing = { overtime:true, canPause:true, pausedAt:1000, pausedMs:250 }
  Object.assign(a, {mode:'mock',deadline:60001,updatedAt:1200,timing:{...timing,pausedMs:-1}})
  await assert.rejects(importData(file(data)), /Invalid mock exam timing/)
  assert.equal((await revisions()).length,0)
  a.timing=timing
  assert.equal((await importData(file(data))).added,4)
  assert.deepEqual(value('attempt','attempt-2').timing,timing)
  assert.equal(value('attempt','attempt-2').deadline,60001)
  assert.equal(value('attempt','attempt-5').timing,undefined)
})

test('retry resumes acknowledged edits without duplicate versions and remaps attempt history', async t => {
  const { storage, revisions, interrupt } = harness(t)
  const progress = file(backup())
  for (const n of [1, 2]) {
    interrupt(n)
    await assert.rejects(importData(progress), /Connection interrupted/)
    assert.equal((await revisions()).length, n)
    assert.equal(storage.size, 1)
    assert.doesNotMatch([...storage.values()][0], /Middle|Original|Latest/)
    store.rows.clear()
  }
  assert.deepEqual(await importData(progress), { added: 4, skipped: 0, reasons: [] })
  assert.equal(storage.size, 0)
  assert.deepEqual((await revisions()).map(r => r.value.prompt[0].text), ['Latest','Middle','Original'])
  for (const [source, version, label] of [[2,1,'Original'],[5,2,'Middle'],[9,3,'Latest']]) {
    const saved = value('attempt', 'attempt-' + source)
    assert.equal(saved.revisions.q, version)
    assert.equal((await loadAttempt(saved))[0].prompt[0].text, label)
  }
  assert.equal((await importData(progress)).added, 0)
  assert.equal((await revisions()).length, 3)
})

test('a matching pre-existing question is kept without an acknowledged import receipt', async t => {
  const { edit, revisions } = harness(t)
  assert.equal((await edit(0, question(2, 'Original').value)).status, 200)
  const result = await importData(file(backup()))
  assert.equal(result.skipped, 3)
  assert.equal(result.added, 1)
  assert.equal((await revisions()).length, 1)
  assert.equal(value('attempt', 'attempt-2').revisions.q, 1)
})

test('a different chain or an intervening edit cannot use an earlier receipt', async t => {
  const { edit, revisions, interrupt } = harness(t)
  const progress = file(backup())
  interrupt(1)
  await assert.rejects(importData(progress), /Connection interrupted/)
  const other = backup()
  other.records[0] = question(9, 'Unrelated')
  await importData(file(other))
  assert.equal((await revisions()).length, 1)
  // Another editor independently writes a value that happens to match the next revision.
  assert.equal((await edit(1, question(5, 'Middle').value)).status, 200)
  await importData(progress)
  assert.equal((await revisions()).length, 2)
  assert.equal(value('question', 'q').prompt[0].text, 'Middle')
  assert.equal(value('attempt', 'attempt-9'), undefined)
})

test('a lost create response leaves the question untouched on retry', async t => {
  const { interrupt, revisions, storage } = harness(t)
  const progress = file(backup())
  interrupt(0, true)
  await assert.rejects(importData(progress), /Connection interrupted/)
  assert.equal(storage.size, 0)
  await importData(progress)
  assert.equal((await revisions()).length, 1)
})

test('a single revision and a complete chain still import when browser storage is unavailable', async t => {
  const { revisions } = harness(t)
  delete globalThis.localStorage
  const data = backup()
  const single = question(1, 'Single')
  single.id = single.value.id = 'other'
  data.records.push(single)
  assert.equal((await importData(file(data))).added, 5)
  assert.equal(value('question', 'other').prompt[0].text, 'Single')
  assert.equal((await revisions()).length, 3)
})

test('restoring and reopening revision-only attempts needs no original bank download',async t=>{
  harness(t)
  Object.assign(store.catalog.courses[0].tests[0],{questionsFile:'original.json',solutionsFile:'answers.json'})
  assert.equal((await importData(file(backup()))).added,4)
  const saved=value('attempt','attempt-2')
  assert.equal((await loadAttempt(saved))[0].prompt[0].text,'Original')
})

test('a backup checks original question IDs without requesting solutions',async t=>{
  harness(t)
  Object.assign(store.catalog.courses[0].tests[0],{questionsFile:'base.json',solutionsFile:'solutions.json'})
  const dispatch=globalThis.fetch
  const requests=[]
  t.mock.method(globalThis,'fetch',async(path,opts)=>{
    if(!path.startsWith('/bank/'))return dispatch(path,opts)
    requests.push(path)
    return Response.json({questions:[{id:'q'}]})
  })
  const data=backup()
  data.history=[]
  data.records=[attempt(1),attempt(2)]
  for(const record of data.records)record.value.revisions={}
  data.records[1].value.ids=['unavailable']
  const result=await importData(file(data))
  assert.equal(result.added,1)
  assert.equal(result.skipped,1)
  assert.deepEqual(requests,['/bank/base.json'])
  store.tests.clear()
})
