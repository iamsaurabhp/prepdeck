import test from 'node:test'
import assert from 'node:assert/strict'
import { busyButton, inlineLoading, loadingView } from '../web/ui.js'

test('signed-out startup skips the library and authenticated UI', async t => {
  const { init } = await import('../web/data.js?guest')
  const fetch = t.mock.method(globalThis, 'fetch', async path => {
    assert.equal(path, '/api/session')
    return Response.json({ user:null })
  })
  await init(() => assert.fail('Signed-out users do not need the dashboard'))
  assert.equal(fetch.mock.callCount(), 1)
})

test('authenticated startup runs the UI, catalog and history concurrently and waits for all three', async t => {
  const { init, store } = await import('../web/data.js?authenticated')
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable:true, value:{ length:0 } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  const ui = Promise.withResolvers()
  const started = new Set()
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === '/api/session') return Response.json({ user:{ id:'test' } })
    started.add(path)
    if (path === '/bank/catalog.json') return Response.json({ courses:[] })
    if (path === '/api/state') return Response.json({ records:[] })
    assert.fail('Unexpected request')
  })
  const opening = init(() => {
    started.add('ui')
    return ui.promise
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(started, new Set(['ui', '/bank/catalog.json', '/api/state']))
  assert.equal(store.catalog, null)
  ui.resolve()
  await opening
  assert.deepEqual(store.catalog, { courses:[] })
})

const course = { tests:[{ id:'base', questionsFile:'q.json', solutionsFile:'s.json' }, { id:'custom' }] }
const questions = [
  { id:'one', contentId:'same', domain:'Original' },
  { id:'two', contentId:'same', domain:'Duplicate' },
  { id:'three', contentId:'unique', domain:'Other' }
]
const solutions = questions.map(q => ({ questionId:q.id, correctOptionIds:['A'] }))
function mockBank(t, failures = new Set()) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async path => {
    requests.push(path)
    if (failures.delete(path)) throw new Error('Connection interrupted')
    if (path === '/bank/q.json') return Response.json({ questions })
    if (path === '/bank/s.json') return Response.json({ solutions })
    assert.fail('Unexpected request')
  })
  return requests
}

test('analytics skips solutions and applies the same edits and deduplication as practice', async t => {
  const { store, courseIndex, coursePool } = await import('../web/data.js?edits')
  const requests = mockBank(t)
  assert.deepEqual(await courseIndex(course), [questions[0], questions[2]])
  const edit = value => store.rows.set('question/' + value.id, { kind:'question', id:value.id, version:1, value })
  edit({ ...questions[1], testId:'base', domain:'Revised', key:['B'] })
  edit({ ...questions[2], testId:'base', hidden:true })
  edit({ id:'extra', testId:'custom', domain:'New', added:true, key:['C'] })
  const index = await courseIndex(course)
  assert.deepEqual(index.map(q => q.domain), ['Original', 'Revised', 'New'])
  assert.deepEqual(requests, ['/bank/q.json'])
  const pool = await coursePool(course)
  assert.deepEqual(index, pool.map(({ id, contentId, domain }) => ({ id, contentId, domain })))
  assert.deepEqual(requests, ['/bank/q.json', '/bank/s.json'])
})

test('concurrent analytics and practice share in-flight downloads', async t => {
  const { courseIndex, coursePool } = await import('../web/data.js?concurrent')
  const requests = mockBank(t)
  await Promise.all([coursePool(course), courseIndex(course), coursePool(course), courseIndex(course)])
  assert.deepEqual(requests.sort(), ['/bank/q.json', '/bank/s.json'])
})

test('retries evict only failed resources and keep successful downloads', async t => {
  const { courseIndex, coursePool } = await import('../web/data.js?retry')
  const requests = mockBank(t, new Set(['/bank/q.json', '/bank/s.json']))
  await assert.rejects(courseIndex(course), /Connection interrupted/)
  await courseIndex(course)
  await assert.rejects(coursePool(course), /Connection interrupted/)
  await coursePool(course)
  await courseIndex(course)
  assert.deepEqual(requests, ['/bank/q.json', '/bank/q.json', '/bank/s.json', '/bank/s.json'])
})

test('loading views announce each destination with decorative placeholders hidden', () => {
  const destinations = ['home','practice','mock','quiz','result','chart','history','bookmark','students','manage','settings','coverage']
  const views = destinations.map(loadingView)
  assert.equal(new Set(views).size, destinations.length)
  for (const view of views) {
    assert.match(view, /role="status"/)
    assert.match(view, /class="wait-preview" aria-hidden="true"/)
  }
  assert.match(loadingView('chart'), /analytics/i)
  assert.match(inlineLoading('<test>'), /&lt;test&gt;/)
})

test('busy buttons restore both icon nodes and the previous disabled and ARIA state', () => {
  const attrs = new Map()
  const nodes = [{ type:'icon' }, { type:'label' }]
  const button = {
    disabled:false, childNodes:nodes,
    getAttribute:key => attrs.get(key),
    setAttribute:(key,value) => attrs.set(key,value),
    removeAttribute:key => attrs.delete(key),
    replaceChildren(...children) { this.childNodes = children },
    set textContent(text) { this.childNodes = [text] }
  }
  const restore = busyButton(button,'Saving…')
  assert.equal(button.disabled, true)
  assert.equal(attrs.get('aria-busy'), 'true')
  assert.deepEqual(button.childNodes, ['Saving…'])
  restore()
  assert.equal(button.disabled, false)
  assert.equal(attrs.has('aria-busy'), false)
  assert.equal(button.childNodes[0], nodes[0])
  assert.equal(button.childNodes[1], nodes[1])
  button.disabled = true
  attrs.set('aria-busy','false')
  busyButton(button)()
  assert.equal(button.disabled, true)
  assert.equal(attrs.get('aria-busy'), 'false')
})
