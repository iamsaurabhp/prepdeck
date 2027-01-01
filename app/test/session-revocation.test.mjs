import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { openDatabase } from '../scripts/d1-local.mjs'
import { adminSession, studentSession } from '../src/auth.js'
import worker from '../src/worker.js'

const host = 'https://study.example'
const pages = new URL('https://pages.example/prepdeck/')
const secret = () => randomBytes(32).toString('base64url')
const hash = text => createHash('sha256').update(text).digest('base64url')
const lifetime = 4 * 60 * 60 * 1000
const cookie = response => response.headers.get('Set-Cookie').split(';')[0]
const send = (env, headers, path = '/api/session', method = 'GET') =>
  worker.fetch(new Request(host + path, { method, headers }), env)
const signOut = (env, headers) => send(env, { Origin:host, ...headers }, '/auth/logout', 'POST')
const count = db => db.prepare('SELECT count(*) AS n FROM auth_sessions').first('n')

async function fixture(t) {
  const DB = openDatabase(':memory:')
  t.after(() => DB.close())
  const env = {
    DB, GITHUB_OWNER_ID:'71', GITHUB_CLIENT_ID:'fixture', GITHUB_CLIENT_SECRET:secret(),
    SESSION_SECRET:secret(), APP_ORIGIN:host, PAGES_URL:pages.href
  }
  const credential = randomUUID()
  const studentId = 'student-' + randomUUID()
  await DB.prepare('INSERT INTO admin_login(user_id,username,salt,verifier,revision) VALUES (?,?,?,?,?)')
    .bind(env.GITHUB_OWNER_ID, 'owner', secret(), secret(), credential).run()
  await DB.prepare(`INSERT INTO students(id,owner_id,username,salt,verifier,revision,created_at)
    VALUES (?,?,?,?,?,?,?)`).bind(studentId, env.GITHUB_OWNER_ID, 'learner', secret(), secret(), credential, Date.now()).run()
  return {
    env, DB, studentId,
    owner: async () => ({ Cookie:cookie(await adminSession(env, host, null, 'owner', credential)) }),
    student: async () => ({ Cookie:cookie(await studentSession(env, host, studentId, credential)) }),
    pagesLogin: async () => {
      const res = await adminSession(env, host, pages, 'owner', credential)
      return { Origin:pages.origin, Authorization:'Bearer ' + (await res.json()).token }
    }
  }
}

test('simultaneous sign-ins have distinct sessions and logout only revokes the selected session', async t => {
  const { env, DB, studentId, owner, student } = await fixture(t)
  const now = Math.floor(Date.now() / 1000) * 1000
  t.mock.method(Date, 'now', () => now)
  for (const [login, id] of [[owner, env.GITHUB_OWNER_ID], [student, studentId]]) {
    const [one, two] = await Promise.all([login(), login()])
    assert.notEqual(one.Cookie, two.Cookie)
    const token = one.Cookie.split('=')[1]
    const row = await DB.prepare('SELECT * FROM auth_sessions WHERE digest=?').bind(hash(token)).first()
    assert.deepEqual({ ...row }, { digest:hash(token), expires_at:(now + lifetime) / 1000 })
    const current = await send(env, one)
    assert.equal(Number(current.headers.get('X-Prepdeck-Session-Expires')), now + lifetime)
    assert.equal((await current.json()).user.id, id)
    const before = await count(DB)
    assert.equal((await signOut(env, one)).status, 200)
    assert.equal((await signOut(env, one)).status, 200)
    assert.equal(await count(DB), before - 1)
    const previous = await send(env, one)
    assert.equal((await previous.json()).user, null)
    assert.equal(previous.headers.has('X-Prepdeck-Session-Expires'), false)
    assert.equal((await send(env, one, '/bank/catalog.json')).status, 401)
    assert.equal((await (await send(env, two)).json()).user.id, id)
  }
})

test('cross-tab sign-out refuses to invalidate a different account', async t => {
  const { env, owner, studentId } = await fixture(t)
  const auth = await owner()
  const stale = await signOut(env, { ...auth, 'X-Prepdeck-User':studentId })
  assert.equal(stale.status, 409)
  assert.equal(stale.headers.has('Set-Cookie'), false)
  assert.equal((await (await send(env, auth)).json()).user.id, env.GITHUB_OWNER_ID)
  assert.equal((await signOut(env, { ...auth, 'X-Prepdeck-User':env.GITHUB_OWNER_ID })).status, 200)
})

test('Pages logout revokes its bearer and cannot clear Worker cookies', async t => {
  const { env, DB, owner, pagesLogin } = await fixture(t)
  const direct = await owner()
  const remote = await pagesLogin()
  const preflight = await send(env, {
    Origin:pages.origin, 'Access-Control-Request-Method':'POST', 'Access-Control-Request-Headers':'authorization'
  }, '/auth/logout', 'OPTIONS')
  assert.equal(preflight.status, 204)
  const active = await send(env, remote)
  assert.match(active.headers.get('Access-Control-Expose-Headers'), /X-Prepdeck-Session-Expires/i)
  assert.equal((await active.json()).user.id, env.GITHUB_OWNER_ID)
  assert.equal((await signOut(env, { ...remote, Origin:'https://untrusted.example' })).status, 403)
  assert.equal((await signOut(env, { ...direct, Origin:pages.origin })).status, 403)
  assert.equal(await count(DB), 2)
  const out = await signOut(env, { ...remote, ...direct })
  assert.equal(out.status, 200)
  assert.equal(out.headers.has('Set-Cookie'), false)
  assert.equal(out.headers.get('Access-Control-Allow-Origin'), pages.origin)
  assert.equal((await (await send(env, remote)).json()).user, null)
  assert.equal((await (await send(env, direct)).json()).user.id, env.GITHUB_OWNER_ID)
})

test('direct-only mode overrides a previous Pages origin without disabling same-origin login', async t => {
  const { env, owner, pagesLogin } = await fixture(t)
  const remote = await pagesLogin()
  const direct = await owner()
  const locked = { ...env, PREPDECK_DIRECT_ONLY:'true' }
  const denied = await send(locked, remote)
  assert.equal(denied.status, 403)
  assert.equal(denied.headers.has('Access-Control-Allow-Origin'), false)
  assert.equal((await send(locked, {}, '/auth/login?pages=1&challenge=' + secret())).status, 400)
  assert.equal((await (await send(locked, direct)).json()).user.id, env.GITHUB_OWNER_ID)
})

test('session reads do not extend expiry and login prunes only a bounded batch of expired rows', async t => {
  const { env, DB, owner } = await fixture(t)
  let now = Math.floor(Date.now() / 1000) * 1000
  t.mock.method(Date, 'now', () => now)
  const first = await owner()
  for (let i = 0; i < 18; i++) await owner()
  now += lifetime - 1
  assert.equal((await (await send(env, first)).json()).user.id, env.GITHUB_OWNER_ID)
  now++
  assert.equal((await (await send(env, first)).json()).user, null)
  assert.equal(await count(DB), 19)
  const current = await owner()
  assert.equal(await count(DB), 4)
  await owner()
  assert.equal(await count(DB), 2)
  assert.equal((await (await send(env, current)).json()).user.id, env.GITHUB_OWNER_ID)
})

test('storage failure cannot grant access or report a successful revocation', async t => {
  const { env, owner } = await fixture(t)
  const auth = await owner()
  const unavailable = { ...env, DB:{ prepare() { throw new Error('private diagnostic') } } }
  const read = await send(unavailable, auth, '/bank/catalog.json')
  assert.equal(read.status, 500)
  assert.doesNotMatch(await read.text(), /private diagnostic/)
  const out = await signOut(unavailable, auth)
  assert.equal(out.status, 503)
  assert.match(out.headers.get('Set-Cookie'), /Max-Age=0/)
  assert.doesNotMatch(await out.text(), /private diagnostic/)
})
