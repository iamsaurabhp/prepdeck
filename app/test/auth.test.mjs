import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { openDatabase } from '../scripts/d1-local.mjs'

// Run against the real router with a stand-in API. No D1 instance, live OAuth app or network.
const workerURL = new URL('../src/worker.js', import.meta.url)
const apiStub = 'export const api = (req, env, id) => env.DB.call(req, id)'
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === './api.js' && context.parentURL === workerURL.href) {
      return { url: 'data:text/javascript,' + encodeURIComponent(apiStub), shortCircuit: true }
    }
    return next(name, context)
  }
})
const { default: worker } = await import(workerURL.href)
hooks.deregister()

const origin = 'https://quiz.example'
const foreign = 'https://other.example'
const owner = { login: 'test-owner', id: 1827 }
const issue = (env, path, init) => worker.fetch(new Request(origin + path, init), env, {})
const cookie = (response, name) => response.headers.getSetCookie().find(c => c.startsWith('__Host-quiz_' + name + '='))
const pair = item => item.split(';')[0]
const signed = token => ({ headers: { Cookie: token } })

function setup(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  return {
    GITHUB_CLIENT_ID: 'example-client',
    GITHUB_CLIENT_SECRET: randomBytes(24).toString('hex'),
    SESSION_SECRET: randomBytes(32).toString('hex'),
    GITHUB_OWNER_ID: String(owner.id),
    ASSETS: {
      async fetch(request) {
        assert.equal(request.headers.has('Cookie'), false)
        return new Response(request.method === 'HEAD' ? null : new URL(request.url).pathname,
          { headers: { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public' } })
      }
    },
    DB: { ...db, call: (req, id) => Response.json({ owner: id, method: req.method }) }
  }
}

async function flow(env) {
  const start = await issue(env, '/auth/login')
  assert.equal(start.status, 303)
  const auth = new URL(start.headers.get('Location'))
  assert.equal(auth.origin + auth.pathname, 'https://github.com/login/oauth/authorize')
  assert.equal(auth.searchParams.get('client_id'), env.GITHUB_CLIENT_ID)
  assert.equal(auth.searchParams.get('redirect_uri'), origin + '/auth/callback')
  assert.equal(auth.searchParams.get('scope'), '')
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(auth.href.includes(env.GITHUB_CLIENT_SECRET), false)
  const state = auth.searchParams.get('state')
  assert.match(state, /^[\w-]{43}$/)
  const context = cookie(start, 'oauth')
  assert.match(context, /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=600$/)
  return { state, challenge: auth.searchParams.get('code_challenge'), token: pair(context) }
}

async function authorize(t, env, profile = owner) {
  const auth = await flow(env)
  const calls = []
  const provider = t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({ url, options })
    if (calls.length === 1) return Response.json({ access_token: 'mock-transient-token' })
    if (profile === null) throw new Error('Internal provider failure: mock-transient-token')
    return Response.json(profile)
  })
  const res = await issue(env, '/auth/callback?state=' + auth.state + '&code=mock-code',
    { headers: { Cookie: auth.token, 'Sec-Fetch-Site': 'cross-site' } })
  provider.mock.restore()
  assert.equal(res.status, 303)
  assert.match(cookie(res, 'oauth'), /Max-Age=0$/)
  assert.equal(calls.length, 2)
  const [exchange, identity] = calls
  assert.equal(exchange.url, 'https://github.com/login/oauth/access_token')
  assert.equal(exchange.options.method, 'POST')
  assert.equal(exchange.options.redirect, 'manual')
  assert.equal(exchange.options.body.get('client_secret'), env.GITHUB_CLIENT_SECRET)
  assert.equal(exchange.options.body.get('code'), 'mock-code')
  assert.equal(exchange.options.body.get('redirect_uri'), origin + '/auth/callback')
  const verifier = exchange.options.body.get('code_verifier')
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), auth.challenge)
  assert.equal(identity.url, 'https://api.github.com/user')
  assert.equal(identity.options.redirect, 'manual')
  assert.equal(identity.options.headers.Authorization, 'Bearer mock-transient-token')
  assert.doesNotMatch(JSON.stringify([...res.headers]), /mock-code|mock-transient-token/)
  return res
}

test('deployment routes all asset requests through the Worker and binds D1', async () => {
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'))
  assert.equal(config.assets.run_worker_first, true)
  assert.equal(config.assets.directory, './dist')
  assert.equal(config.assets.binding, 'ASSETS')
  assert.equal(config.d1_databases[0].binding, 'DB')
})

test('static UI is public, while unconfigured or anonymous requests cannot read questions or progress', async t => {
  const env = setup(t)
  for (const path of ['/', '/app.js', '/style.css', '/font.woff2', '/favicon.svg', '/icon.png']) {
    const result = await issue(env, path)
    assert.equal(await result.text(), path)
    assert.match(result.headers.get('Content-Security-Policy'), /script-src 'self' 'wasm-unsafe-eval';/)
    assert.equal(result.headers.has('Access-Control-Allow-Origin'), false)
  }
  for (const path of ['/bank/catalog.json', '/bank/questions/kcna/01.json', '/bank/solutions/kcna/01.json',
    '/bank/images/anything.png', '/api/attempts']) {
    assert.equal((await issue(env, path)).status, 401)
  }
  for (const path of ['/catalog.json', '/.dev.vars', '/bank.sqlite', '/src/worker.js', '/anything/other.js']) {
    assert.equal((await issue(env, path)).status, 404)
  }
  assert.deepEqual(await (await issue(env, '/api/session')).json(), { user: null, local: false, configured: true })
  for (const bad of [{ SESSION_SECRET: 'short' }, { GITHUB_OWNER_ID: 'test-owner' }, { GITHUB_CLIENT_SECRET: '' }]) {
    const e = { ...env, ...bad, LOCAL: true }
    assert.equal((await issue(e, '/auth/login')).status, 503)
    assert.equal((await issue(e, '/bank/catalog.json')).status, 401)
    assert.deepEqual(await (await issue(e, '/api/session')).json(), { user: null, local: false, configured: false })
  }
})

test('OAuth state is browser-bound and expires, and invalid callbacks never contact GitHub', async t => {
  const env = setup(t)
  const mock = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch') })
  const a = await flow(env)
  const b = await flow(env)
  assert.notEqual(a.state, b.state)
  const url = '/auth/callback?code=mock&state=' + a.state
  for (const token of ['', b.token, a.token + 'x', a.token + '; ' + a.token]) {
    assert.equal((await issue(env, url, signed(token))).headers.get('Location'), origin + '/?auth=state')
  }
  const denied = await issue(env, '/auth/callback?error=access_denied&state=' + a.state, signed(a.token))
  assert.equal(denied.headers.get('Location'), origin + '/?auth=denied')
  const later = Date.now() + 601000
  t.mock.method(Date, 'now', () => later)
  assert.equal((await issue(env, url, signed(a.token))).headers.get('Location'), origin + '/?auth=state')
  assert.equal(mock.mock.callCount(), 0)
})

test('only public interface assets are eligible for PWA reuse', async t => {
  const env=setup(t)
  for(const path of ['/quiz.js','/style.css','/prepdeck_bg.wasm','/geist.woff2']){
    const res=await issue(env,path)
    assert.equal(res.headers.get('X-Prepdeck-Asset'),'public')
    assert.equal(res.headers.get('Cache-Control'),'private, no-cache')
  }
  for(const path of ['/','/index.html','/sw.js','/client-config.js','/api/session','/bank/catalog.json']){
    const res=await issue(env,path)
    assert.equal(res.headers.has('X-Prepdeck-Asset'),false)
    assert.match(res.headers.get('X-Robots-Tag'),/noindex/)
    assert.match(res.headers.get('Cache-Control'),/no-store/)
  }
})

test('owner ID controls access even if the provider returns an identical login', async t => {
  const env = setup(t)
  for (const [profile, reason] of [[{ ...owner, id: owner.id + 1 }, 'owner'], [null, 'provider']]) {
    const result = await authorize(t, env, profile)
    assert.equal(result.headers.get('Location'), origin + '/?auth=' + reason)
    assert.equal(cookie(result, 'session'), undefined)
  }
})

test('one authorized account can read approved assets and API, session must be valid for this host and owner', async t => {
  const env = setup(t)
  const result = await authorize(t, env)
  assert.equal(result.headers.get('Location'), origin + '/')
  const item = cookie(result, 'session')
  assert.match(item, /; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=14400$/)
  const token = pair(item)
  const opts = signed(token)
  assert.deepEqual(await (await issue(env, '/api/session', opts)).json(),
    { user: { id: String(owner.id), login: owner.login }, local: false, configured: true })
  for (const path of ['/bank/catalog.json', '/bank/questions/saa-c03-bonso/01.json',
    '/bank/solutions/ccao-f/04.json', '/bank/images/' + 'a'.repeat(64) + '.webp']) {
    const response = await issue(env, path, opts)
    assert.equal(await response.text(), path)
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(response.headers.has('Access-Control-Allow-Origin'), false)
  }
  for (const path of ['/bank/bank.sqlite', '/bank/', '/bank/app.js', '/bank/solutions/kcna/a.json']) {
    assert.equal((await issue(env, path, opts)).status, 404)
  }
  const api = await issue(env, '/api/attempts', { method: 'PUT', headers: { Cookie: token, Origin: origin } })
  assert.deepEqual(await api.json(), { owner: String(owner.id), method: 'PUT' })
  const protectedPath = '/bank/catalog.json'
  assert.equal((await issue(env, protectedPath, signed(token + 'x'))).status, 401)
  assert.equal((await issue({ ...env, GITHUB_OWNER_ID: '2' }, protectedPath, opts)).status, 401)
  assert.equal((await worker.fetch(new Request(foreign + protectedPath, opts), env)).status, 401)
  const later = Date.now() + 14401000
  t.mock.method(Date, 'now', () => later)
  assert.equal((await issue(env, protectedPath, opts)).status, 401)
})

test('only same-origin mutations and logout are accepted, and both cookies clear', async t => {
  const env = setup(t)
  const token = pair(cookie(await authorize(t, env), 'session'))
  assert.equal((await issue(env, '/auth/logout', signed(token))).status, 405)
  for (const path of ['/api/attempts', '/auth/logout']) {
    for (const headers of [{}, { Origin: foreign }, { Origin: origin, 'Sec-Fetch-Site': 'cross-site' }]) {
      assert.equal((await issue(env, path, { method: 'POST', headers: { ...headers, Cookie: token } })).status, 403)
    }
  }
  const out = await issue(env, '/auth/logout', { method: 'POST', headers: { Origin: origin, Cookie: token } })
  assert.deepEqual(await out.json(), { ok: true })
  assert.equal((await issue(env, '/bank/catalog.json', signed(token))).status, 401)
  for (const k of ['session', 'oauth']) assert.match(cookie(out, k), /Max-Age=0$/)
  assert.equal((await worker.fetch(new Request('http://quiz.example/'), env)).status, 400)
  assert.equal((await issue({ ...env, APP_ORIGIN: foreign }, '/auth/login')).status, 403)
})
