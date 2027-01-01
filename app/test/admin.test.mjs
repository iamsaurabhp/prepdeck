import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import worker from '../src/worker.js'
import { openDatabase } from '../scripts/d1-local.mjs'

const host = 'https://study.example'
const pages = 'https://owner.github.io'
const bytes = () => randomBytes(32).toString('base64url')
const fixture = () => ({ username: 'study.admin_1', salt: bytes(), proof: bytes() })
const run = (env, path, init) => worker.fetch(new Request(host + path, init), env, {})

function setup(t) {
  const DB = openDatabase(':memory:')
  t.after(() => DB.close())
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'stub' })
    if (url === 'https://api.github.com/user') return Response.json({ id: 307, login: 'test-owner' })
    throw new Error('Unexpected network request')
  })
  return {
    DB, APP_ORIGIN: host, PAGES_URL: pages + '/prepdeck/', GITHUB_OWNER_ID: '307',
    GITHUB_CLIENT_ID: 'stub-client', GITHUB_CLIENT_SECRET: bytes(), SESSION_SECRET: bytes(),
    ASSETS: { fetch: async () => new Response('private fixture') }
  }
}

function client(env, origin, auth = {}) {
  async function send(path, method = 'GET', data) {
    const headers = { Origin: origin, 'Sec-Fetch-Site': origin === host ? 'same-origin' : 'cross-site', ...auth }
    if (data) headers['Content-Type'] = 'application/json'
    const res = await run(env, path, { method, headers, body: JSON.stringify(data) })
    assert.match(res.headers.get('Cache-Control'), /no-store/)
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin === pages ? pages : null)
    if (origin === pages) assert.equal(res.headers.has('Set-Cookie'), false)
    return res
  }
  return {
    send,
    async info() {
      const res = await send('/api/admin')
      assert.equal(res.status, 200)
      return res.json()
    },
    set: data => send('/api/admin', 'PUT', data),
    login: ({ username, proof }) => send('/api/admin/login', 'POST', { username, proof })
  }
}

const sessionCookie = res => res.headers.getSetCookie().find(c => c.startsWith('__Host-quiz_session='))

// Run the actual OAuth callback and, for Pages, redeem the browser-bound ticket.
async function github(env, origin) {
  const verifier = bytes()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const start = await run(env, '/auth/login' + (origin === pages ? '?pages=1&challenge=' + challenge : ''))
  const state = new URL(start.headers.get('Location')).searchParams.get('state')
  const callback = await run(env, '/auth/callback?code=stub&state=' + state, {
    headers: { Cookie: start.headers.get('Set-Cookie').split(';')[0], 'Sec-Fetch-Site': 'cross-site' }
  })
  if (origin === host) return client(env, host, { Cookie: sessionCookie(callback).split(';')[0] })
  const ticket = new URL(callback.headers.get('Location')).hash.slice('#ticket='.length)
  const res = await client(env, pages).send('/auth/exchange', 'POST', { ticket, verifier })
  assert.equal(res.status, 200)
  return client(env, pages, { Authorization: 'Bearer ' + (await res.json()).token })
}

async function password(env, origin, data) {
  const res = await client(env, origin).login(data)
  assert.equal(res.status, 200)
  if (origin === pages) {
    const { token } = await res.json()
    assert.match(token, /^[\w-]+\.[\w-]{43}$/)
    return client(env, pages, { Authorization: 'Bearer ' + token })
  }
  assert.deepEqual(await res.json(), { ok: true })
  const cookie = sessionCookie(res)
  assert.match(cookie, /; Path=\/; Secure; HttpOnly; SameSite=Lax/)
  return client(env, host, { Cookie: cookie.split(';')[0] })
}

for (const origin of [host, pages]) {
  test(origin + ' requires recent GitHub sign-in to set, replace or disable credentials', async t => {
    const env = setup(t), anon = client(env, origin), data = fixture()
    assert.deepEqual(await anon.info(), { salt: null })
    assert.equal((await anon.set(data)).status, 403)
    assert.equal((await anon.login(data)).status, 401)
    const owner = await github(env, origin)
    assert.equal((await owner.info()).canManage, true)
    for (const bad of [{ username: 'ab' }, { username: 'x'.repeat(41) }, { username: 'bad/name' },
      { salt: 'short' }, { proof: null }, { proof: 'invalid' }]) {
      assert.equal((await owner.set({ ...data, ...bad })).status, 400)
    }
    assert.equal((await owner.set(data)).status, 200)
    assert.deepEqual(await anon.info(), { salt: data.salt })
    assert.equal((await owner.info()).username, data.username)
    const signed = await password(env, origin, data)
    assert.equal((await signed.info()).canManage, false)
    assert.equal((await signed.set(fixture())).status, 403)
    assert.equal((await signed.set({ disable: true })).status, 403)
    const later = Date.now() + 601000
    t.mock.method(Date, 'now', () => later)
    assert.equal((await owner.info()).canManage, false)
    assert.equal((await owner.set({ disable: true })).status, 403)
    assert.equal((await owner.send('/bank/catalog.json')).status, 200)
    const refreshed = await github(env, origin)
    assert.equal((await refreshed.set({ disable: true })).status, 200)
    assert.deepEqual(await anon.info(), { salt: null })
    assert.equal((await signed.send('/bank/catalog.json')).status, 401)
    assert.equal((await anon.login(data)).status, 401)
  })
}

test('password sessions share owner data, keep credentials out of progress and expire on replacement', async t => {
  const env = setup(t), owner = await github(env, pages), first = fixture(), second = fixture()
  assert.equal((await owner.set(first)).status, 200)
  const saved = await env.DB.prepare('SELECT * FROM admin_login').first()
  assert.equal(saved.user_id, env.GITHUB_OWNER_ID)
  assert.ok(!JSON.stringify(saved).includes(first.proof))
  const direct = await password(env, host, first), split = await password(env, pages, first)
  for (const session of [direct, split]) {
    assert.equal((await (await session.send('/api/session')).json()).user.id, env.GITHUB_OWNER_ID)
    assert.equal((await session.send('/bank/catalog.json')).status, 200)
    assert.deepEqual((await (await session.send('/api/state')).json()).records, [])
  }
  assert.equal(await env.DB.prepare('SELECT count(*) AS n FROM app_records').first('n'), 0)
  const value = { title: 'A saved quiz' }
  assert.equal((await direct.send('/api/state/attempt/one', 'PUT', { version: 0, value })).status, 200)
  assert.equal((await owner.set(second)).status, 200)
  for (const session of [direct, split]) assert.equal((await session.send('/api/state')).status, 401)
  assert.equal((await client(env, pages).login(first)).status, 401)
  for (const session of [owner, await password(env, pages, second)]) {
    const { records } = await (await session.send('/api/state')).json()
    assert.equal(records.length, 1)
    assert.deepEqual(records[0].value, value)
  }
})

test('foreign origins cannot read admin settings, change credentials or sign in', async t => {
  const env = setup(t), data = fixture(), owner = await github(env, host)
  assert.equal((await owner.set(data)).status, 200)
  const res = await client(env, host).login(data)
  const cookie = sessionCookie(res).split(';')[0]
  const foreign = client(env, 'https://other.example', { Cookie: cookie })
  assert.equal((await foreign.send('/api/admin')).status, 403)
  assert.equal((await foreign.set({ disable: true })).status, 403)
  assert.equal((await foreign.login(data)).status, 403)
  assert.equal((await client(env, pages, { Cookie: cookie }).send('/api/state')).status, 401)
  const { token } = await (await client(env, pages).login(data)).json()
  assert.equal((await client(env, host, { Authorization: 'Bearer ' + token }).send('/api/state')).status, 401)
})

test('wrong names and proofs share a five-minute throttle without locking out GitHub', async t => {
  const env = setup(t), owner = await github(env, host), anon = client(env, pages), data = fixture()
  assert.equal((await owner.set(data)).status, 200)
  const wrong = { ...data, proof: bytes() }
  const errors = await Promise.all([anon.login({ ...data, username: 'other' }), anon.login(wrong)])
  for (const res of errors) assert.equal(res.status, 401)
  assert.deepEqual(await errors[0].json(), await errors[1].json())
  const burst = await Promise.all(Array.from({ length: 4 }, () => anon.login(wrong)))
  assert.deepEqual(burst.map(r => r.status).sort(), [401, 401, 401, 429])
  assert.equal((await owner.send('/api/state')).status, 200)
  const later = Date.now() + 301000
  t.mock.method(Date, 'now', () => later)
  await password(env, pages, data)
})
