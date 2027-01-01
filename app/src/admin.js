import { adminSession, sessionClaims } from './auth.js'
import { payload } from './pages.js'

const utf8 = new TextEncoder()
export const proofShape = x => typeof x === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(x)
export const usernameShape = x => typeof x === 'string' && /^[a-zA-Z0-9._-]{3,40}$/.test(x)
const error = (status, error) => Response.json({ error }, { status })
const denied = () => error(401, 'Check your username and password and try again.')
const seconds = () => Math.floor(Date.now() / 1000)
const fresh = claims => !!claims && claims.credential === undefined &&
  Number.isSafeInteger(claims.githubAt) && seconds() - claims.githubAt <= 600

// The browser does the expensive salted PBKDF2 step. Its output is a password
// equivalent: never log it or store it. D1 only receives a keyed verifier.
// The domain prefix cannot be a session payload, which is always base64url.
export async function verifierKey(env, role = 'admin') {
  const root = await crypto.subtle.importKey('raw', utf8.encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const key = await crypto.subtle.sign('HMAC', root, utf8.encode('prepdeck:' + role + '-verifier:v1'))
  return crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}
const input = (id, username, salt, proof) => utf8.encode(JSON.stringify([id, username.toLowerCase(), salt, proof]))

async function signIn(request, env, url, pages, id) {
  const body = await payload(request)
  if (!usernameShape(body?.username) || !proofShape(body?.proof)) return denied()
  // Reserve a slot atomically before checking credentials. The limit is per
  // owner, independent of the submitted username, network and browser.
  const now = seconds()
  const row = await env.DB.prepare(`UPDATE admin_login SET
    attempts = CASE WHEN window_until <= ? THEN 1 ELSE attempts + 1 END,
    window_until = CASE WHEN window_until <= ? THEN ? ELSE window_until END
    WHERE user_id = ? AND (window_until <= ? OR attempts < 5)
    RETURNING username, salt, verifier, revision`).bind(now, now, now + 300, id, now).first()
  if (!row) {
    const limited = await env.DB.prepare('SELECT window_until FROM admin_login WHERE user_id = ?').bind(id).first()
    if (!limited) return denied()
    return Response.json({ error: 'Too many attempts. Try again in five minutes or use GitHub.' },
      { status: 429, headers: { 'Retry-After': String(Math.max(1, limited.window_until - now)) } })
  }
  const valid = await crypto.subtle.verify('HMAC', await verifierKey(env),
    Uint8Array.from(atob(row.verifier), c => c.charCodeAt(0)),
    input(id, body.username, row.salt, body.proof))
  if (!valid) return denied()
  const result = await env.DB.prepare('UPDATE admin_login SET attempts=0, window_until=0 WHERE user_id=? AND revision=?')
    .bind(id, row.revision).run()
  if (!result.meta.changes) return denied()
  return adminSession(env, url.origin, pages, row.username, row.revision)
}

export async function admin(request, env, url, pages) {
  const id = String(env.GITHUB_OWNER_ID)
  const methodError = () => error(405, 'Method not allowed.')
  if (url.pathname === '/api/admin/login') {
    return request.method === 'POST' ? signIn(request, env, url, pages, id) : methodError()
  }
  const claims = await sessionClaims(request, env, pages)
  if (request.method === 'GET') {
    const row = await env.DB.prepare('SELECT username, salt FROM admin_login WHERE user_id = ?').bind(id).first()
    const result = { salt: row?.salt ?? null }
    if (claims) Object.assign(result, { username: row?.username ?? null, canManage: fresh(claims) })
    return Response.json(result)
  }
  if (request.method !== 'PUT') return methodError()
  if (!fresh(claims)) return error(403, 'Sign in again with GitHub to manage your admin password.')
  const body = await payload(request)
  if (body?.disable === true && Object.keys(body).length === 1) {
    await env.DB.prepare('DELETE FROM admin_login WHERE user_id = ?').bind(id).run()
    return Response.json({ ok: true })
  }
  if (!usernameShape(body?.username) || !proofShape(body?.proof) || !proofShape(body?.salt)) {
    return error(400, 'Invalid credentials. Check the username and try again.')
  }
  const { username, salt, proof } = body
  const conflict = await env.DB.prepare('SELECT 1 FROM students WHERE owner_id=? AND username=? COLLATE NOCASE')
    .bind(id, username).first()
  if (conflict) return error(409, 'Choose a username that is not already assigned to a student.')
  const signature = await crypto.subtle.sign('HMAC', await verifierKey(env), input(id, username, salt, proof))
  const verifier = btoa(String.fromCharCode(...new Uint8Array(signature)))
  await env.DB.prepare(`INSERT INTO admin_login (user_id, username, salt, verifier, revision)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
    username=excluded.username, salt=excluded.salt, verifier=excluded.verifier, revision=excluded.revision,
    attempts=0, window_until=0`).bind(id, username, salt, verifier, crypto.randomUUID()).run()
  return Response.json({ ok: true })
}
