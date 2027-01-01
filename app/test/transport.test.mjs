import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { prepare, request, signIn, signOut, split, passwordProof, adminSignIn } from '../web/transport.js'

const pages = 'https://reader.example/prepdeck/'
const server = 'https://study.example'
const random = () => randomBytes(32).toString('base64url')

// A self-contained browser stub. All calls are intercepted before any network I/O.
function harness(t, configured = server) {
  const results = [], redirects = [], values = new Map()
  const original = { fetch: globalThis.fetch, window: globalThis.window }
  const location = {
    href: pages + 'index.html',
    get origin() { return new URL(this.href).origin },
    assign: url => redirects.push(['assign', url]),
    replace: url => redirects.push(['replace', url])
  }
  const sessionStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  }
  const browser = {
    PREPDECK_API: configured, location, sessionStorage,
    get localStorage() { throw new Error('Unexpected persistent storage access') },
    history: { state: null, replaceState(_, title, href) { location.href = new URL(href, location.href).href } }
  }
  browser.top = browser
  globalThis.window = browser
  let reply = () => Response.json({ user: { id: 'demo' } })
  globalThis.fetch = async (url, init = {}) => {
    results.push({ url, init })
    return reply(url, init)
  }
  t.after(() => {
    globalThis.fetch = original.fetch
    if (original.window === undefined) delete globalThis.window
    else globalThis.window = original.window
  })
  async function login(token = random() + '.' + random()) {
    await signIn()
    const proof = [...values.entries()].find(([key]) => key.endsWith(':verifier'))?.[1]
    const redirect = new URL(redirects.at(-1)[1])
    const digest = createHash('sha256').update(proof, 'utf8').digest('base64url')
    assert.equal(proof.length, 43)
    assert.equal(redirect.href, server + '/auth/login?pages=1&challenge=' + digest)
    assert.ok(!redirect.href.includes(proof))
    const ticket = random()
    location.href = pages + '#ticket=' + ticket
    reply = (url, init) => {
      assert.equal(location.href, pages, 'fragment removed before exchange')
      assert.equal(url, server + '/auth/exchange')
      assert.equal(init.method, 'POST')
      assert.equal(init.headers.get('Content-Type'), 'application/json')
      assert.equal(init.headers.has('Authorization'), false)
      assert.equal(init.credentials, 'omit')
      assert.equal(init.redirect, 'error')
      assert.deepEqual(JSON.parse(init.body), { ticket, verifier: proof })
      return Response.json({ token })
    }
    await prepare()
    reply = () => Response.json({ user: { id: 'demo' } })
    return token
  }
  return { browser, location, results, values, redirects, login, respond: handler => { reply = handler } }
}

test('default origin keeps normal requests and signs out with a POST', async t => {
  const h = harness(t, '')
  assert.equal(split(), false)
  delete h.browser.PREPDECK_API
  assert.equal(split(), false)
  await prepare()
  const init = { cache: 'no-store' }
  await request('/bank/catalog.json', init)
  assert.deepEqual(h.results[0], { url: '/bank/catalog.json', init })
  await signIn()
  assert.deepEqual(h.redirects.pop(), ['assign', '/auth/login'])
  h.respond(() => new Response(null, { status: 503 }))
  await assert.rejects(signOut(), /Sign-out failed/)
  assert.equal(h.redirects.length, 0)
  h.respond(() => new Response(null, { status: 204 }))
  await signOut()
  assert.equal(h.results.at(-1).url, '/auth/logout')
  assert.equal(h.results.at(-1).init.method, 'POST')
  assert.deepEqual(h.redirects.pop(), ['replace', pages])
  assert.equal(h.values.size, 0)
})

test('ticket exchange is one-time, bound to the verifier and scoped to the app and backend', async t => {
  const h = harness(t, server + '/')
  assert.equal(split(), true)
  const token = await h.login()
  await prepare()
  assert.equal(h.results.length, 1)
  assert.deepEqual([...h.values.values()], [token])
  const paths = ['/api/session', '/api/state/attempt/quiz:1', '/bank/catalog.json',
    '/bank/questions/saa-c03-bonso/01.json', '/api/images/' + crypto.randomUUID()]
  for (const path of paths) {
    const headers = { 'X-Example': 'ok', Authorization: 'Bearer ignored', Cookie: 'ignored' }
    const res = await request(path, { credentials: 'include', redirect: 'follow', headers })
    assert.deepEqual(await res.json(), { user: { id: 'demo' } })
    const { url, init } = h.results.at(-1)
    assert.equal(url, server + path)
    assert.equal(init.headers.get('Authorization'), 'Bearer ' + token)
    assert.equal(init.headers.get('X-Example'), 'ok')
    assert.equal(init.headers.get('Cookie'), null)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.equal(headers.Authorization, 'Bearer ignored')
  }
  h.location.href = 'https://reader.example/other/'
  await request('/api/session')
  assert.equal(h.results.at(-1).init.headers.has('Authorization'), false)
  h.location.href = pages
  h.browser.PREPDECK_API = 'https://other.example'
  await request('/api/state')
  assert.equal(h.results.at(-1).init.headers.has('Authorization'), false)
  h.browser.PREPDECK_API = server
  const before = h.results.length
  await signOut()
  assert.equal(h.results.length, before + 1)
  const logout = h.results.at(-1)
  assert.equal(logout.url, server + '/auth/logout')
  assert.equal(logout.init.method, 'POST')
  assert.equal(logout.init.credentials, 'omit')
  assert.equal(logout.init.redirect, 'error')
  assert.equal(logout.init.headers.get('Authorization'), 'Bearer ' + token)
  assert.equal(h.values.size, 0)
  assert.deepEqual(h.redirects.at(-1), ['replace', pages])
})

test('invalid or repeated tickets are removed and never sent without their tab verifier', async t => {
  const h = harness(t)
  h.location.href = pages + '#ticket=' + random()
  await assert.rejects(prepare(), /Sign-in/)
  assert.equal(h.location.href, pages)
  for (const fragment of ['ticket=', 'ticket=short', 'ticket=' + random() + '&ticket=' + random(), 'x=1&ticket=' + random()]) {
    await signIn()
    h.location.href = pages + '#' + fragment
    await assert.rejects(prepare(), /Sign-in/)
    assert.equal(h.location.href, pages)
    assert.equal(h.values.size, 0)
  }
  await signIn()
  h.location.href = pages + '?auth=denied'
  await prepare()
  assert.equal(h.values.size, 0)
  assert.equal(h.results.length, 0)
})

test('exchange failures, malformed bearers and reauthentication clear stale credentials', async t => {
  const h = harness(t)
  const token = await h.login()
  await signIn()
  assert.ok(![...h.values.values()].includes(token))
  const pending = [...h.values.values()][0]
  await signIn()
  assert.notEqual([...h.values.values()][0], pending)
  for (const bad of [new Response(null, { status: 401 }), Response.json({ token: 'bad\nheader' })]) {
    h.location.href = pages + '#ticket=' + random()
    h.respond(() => bad)
    await assert.rejects(prepare(), /Sign-in/)
    assert.equal(h.values.size, 0)
    await signIn()
  }
})

test('401 and anonymous session responses expire the correct token without consuming the response', async t => {
  const h = harness(t)
  await h.login()
  h.respond(() => Response.json({ user: null }))
  const res = await request('/api/session')
  assert.deepEqual(await res.json(), { user: null })
  assert.equal(h.values.size, 0)
  await h.login()
  h.respond(() => Response.json({ error: 'Expired' }, { status: 401 }))
  assert.equal((await request('/bank/catalog.json')).status, 401)
  assert.equal(h.values.size, 0)
  await h.login()
  let expire
  h.respond(() => new Promise(resolve => { expire = resolve }))
  const oldRequest = request('/api/state')
  const next = await h.login()
  expire(new Response(null, { status: 401 }))
  await oldRequest
  assert.deepEqual([...h.values.values()], [next])
})

test('sign-out wins against a late ticket exchange', async t => {
  const h = harness(t)
  await signIn()
  h.location.href = pages + '#ticket=' + random()
  let resolve
  h.respond(() => new Promise(done => { resolve = done }))
  const pending = prepare()
  await signOut()
  resolve(Response.json({ token: random() }))
  await pending
  assert.equal(h.values.size, 0)
})

test('Pages transport and private Worker exchange a fixture identity and save an attempt entirely in memory', async t => {
  const { default: worker } = await import('../src/worker.js')
  const { issueTicket, pagesChallenge } = await import('../src/pages.js')
  const { openDatabase } = await import('../scripts/d1-local.mjs')
  const h = harness(t)
  const env = {
    DB: openDatabase(':memory:'), APP_ORIGIN: server, PAGES_URL: pages,
    GITHUB_CLIENT_ID: 'test', GITHUB_CLIENT_SECRET: random(), GITHUB_OWNER_ID: '123',
    SESSION_SECRET: random(),
    ASSETS: { fetch(req) {
      assert.equal(req.headers.has('Authorization'), false)
      return Response.json({ courses: [] })
    } }
  }
  t.after(() => env.DB.close())
  const target = new URL(pages)
  h.respond(async (url, init) => {
    const headers = new Headers(init.headers)
    headers.set('Origin', target.origin)
    headers.set('Sec-Fetch-Site', 'cross-site')
    assert.equal(init.credentials, 'omit')
    const response = await worker.fetch(new Request(url, { ...init, headers }), env)
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), target.origin)
    return response
  })
  await signIn()
  const redirect = new URL(h.redirects[0][1])
  const { challenge } = pagesChallenge(new Request(redirect), redirect, target)
  const identity = { id: '123', login: 'learner' }
  h.location.href = await issueTicket(env, server, target, challenge, identity)
  await prepare()
  assert.deepEqual((await (await request('/api/session')).json()).user, identity)
  assert.deepEqual(await (await request('/bank/catalog.json')).json(), { courses: [] })
  const response = await request('/api/state/attempt/demo-1', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 0, value: { title: 'Demo' } })
  })
  assert.equal(response.status, 200)
  const saved = (await response.json()).record
  assert.equal(saved.value.title, 'Demo')
  assert.deepEqual((await (await request('/api/state')).json()).records, [saved])
  const password = random(), salt = random()
  const proof = await passwordProof(password, salt)
  const set = await request('/api/admin', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username:'reader', salt, proof })
  })
  assert.equal(set.status, 200)
  await signOut()
  assert.equal((await (await request('/api/session')).json()).user, null)
  assert.equal((await request('/bank/catalog.json')).status, 401)
  await assert.rejects(adminSignIn('reader',random(),salt), /username and password/i)
  assert.equal(h.values.size, 0)
  await adminSignIn('reader',password,salt)
  assert.deepEqual(h.redirects.at(-1), ['replace', pages])
  assert.equal(h.values.size, 1)
  for (const value of h.values.values()) {
    assert.ok(!value.includes(password) && !value.includes(proof))
  }
  assert.deepEqual((await (await request('/api/state')).json()).records, [saved])
  await signOut()
  assert.equal(h.values.size, 0)
})

test('reject untrusted destinations, encoded traversal and invalid backend configuration before fetching', async t => {
  const h = harness(t)
  for (const path of ['https://attacker.test/api/state', '//attacker.test/x', '/api/../state',
    '/api/%2e%2e/x', '/api//x', '/api/x%2Fy', '/api/x\\y', '/any/path', '/auth/login', '/bank/a?url=x']) {
    await assert.rejects(request(path))
  }
  for (const configured of ['http://study.example', '//example', 'https://user@site.example',
    'https://study.example/path', 'https://study.example/?x', 'https://study.example/#x', 'https://reader.example']) {
    h.browser.PREPDECK_API = configured
    await assert.rejects(request('/api/session'))
    await assert.rejects(signIn())
  }
  assert.equal(h.results.length, 0)
  assert.equal(h.redirects.length, 0)
})

test('same-origin diagrams render directly without accessing tab storage', async t => {
  const h = harness(t, '')
  const { imageSource, startImages } = await import('../web/data.js?direct')
  const original = 'images/' + 'a'.repeat(64) + '.webp'
  const upload = '/api/images/' + crypto.randomUUID()
  startImages()
  assert.equal(imageSource(original), 'src="/bank/' + original + '"')
  assert.equal(imageSource(upload), 'src="' + upload + '"')
  assert.throws(() => imageSource('https://other.example/illustration.png'))
  assert.throws(() => imageSource('/api/images/./x'))
  assert.equal(h.results.length, 0)
})

test('private images share one fetch, release detached blobs and expire with the login', async t => {
  const h = harness(t)
  const token = await h.login()
  const { imageSource, startImages } = await import('../web/data.js?private')
  const original = 'images/' + 'b'.repeat(64) + '.png'
  const upload = '/api/images/' + crypto.randomUUID()
  assert.equal(imageSource(original), 'data-private-image="/bank/' + original + '"')
  assert.equal(imageSource(upload), 'data-private-image="' + upload + '"')
  const events = new EventTarget()
  h.browser.addEventListener = events.addEventListener.bind(events)
  h.browser.dispatchEvent = events.dispatchEvent.bind(events)

  // Simulate attaching two views of the same diagram to the document.
  let connect, intersect
  const interested = new Set(), revoked = new Set()
  const originalRevoke = URL.revokeObjectURL
  const fake = path => ({
    dataset: { privateImage: path }, alt: 'Diagram', isConnected: true,
    matches: () => true, removeAttribute(name) { delete this[name] }
  })
  const thumbnail = fake('/bank/' + original)
  const zoom = fake('/bank/' + original)
  globalThis.document = { body: { querySelectorAll: () => [thumbnail] } }
  globalThis.MutationObserver = class {
    constructor(callback) { connect = (addedNodes, removedNodes) => callback([{ addedNodes, removedNodes }]) }
    observe() {}
  }
  globalThis.IntersectionObserver = class {
    constructor(callback) { intersect = () => callback([...interested].map(target => ({ target, isIntersecting:true }))) }
    observe(img) { interested.add(img) }
    unobserve(img) { interested.delete(img) }
  }
  URL.revokeObjectURL = url => { revoked.add(url); originalRevoke(url) }
  t.after(() => {
    URL.revokeObjectURL = originalRevoke
    delete globalThis.document
    delete globalThis.MutationObserver
    delete globalThis.IntersectionObserver
  })
  h.respond(() => new Response(Uint8Array.of(1, 2, 3), { headers: { 'Content-Type': 'image/png' } }))
  startImages()
  connect([zoom], [])
  assert.equal(interested.size, 2)
  assert.equal(h.results.length, 1)
  intersect()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.results.length, 2)
  assert.equal(h.results[1].init.headers.get('Authorization'), 'Bearer ' + token)
  assert.match(thumbnail.src, /^blob:/)
  assert.match(zoom.src, /^blob:/)
  assert.notEqual(zoom.src, thumbnail.src)
  const old = zoom.src
  zoom.isConnected = false
  connect([], [zoom])
  assert.ok(revoked.has(old))
  assert.ok(!revoked.has(thumbnail.src))
  const repeat = fake('/bank/' + original)
  connect([repeat], [])
  intersect()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.results.length, 2)
  assert.match(repeat.src, /^blob:/)
  const last = fake(upload)
  h.respond(() => new Response(null, { status: 401 }))
  connect([last], [])
  intersect()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.results[2].url, server + upload)
  assert.equal(revoked.size, 3)
  assert.equal(h.values.size, 0)
  assert.equal(thumbnail.src, undefined)
  assert.match(last.alt, /Sign in/)
})
