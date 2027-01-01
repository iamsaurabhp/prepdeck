import { issueTicket, redeemTicket } from './pages.js'

// GitHub identifies the owner once. Only a short identity claim survives the callback.
const SESSION = '__Host-quiz_session'
const FLOW = '__Host-quiz_oauth'
const PAGES = 'quiz-pages-v1'
const PAGES_SECONDS = 4 * 60 * 60
const SESSION_SECONDS = 7 * 24 * 60 * 60
const FLOW_SECONDS = 10 * 60
const utf8 = new TextEncoder()
const now = () => Math.floor(Date.now() / 1000)
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))

function decode(value) {
  const bin = atob(value.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0))
  if (encode(bytes) !== value) throw new Error('Invalid encoding')
  return bytes
}

export function configured(env) {
  return Boolean(typeof env.GITHUB_CLIENT_ID === 'string' && env.GITHUB_CLIENT_ID.trim()
    && typeof env.GITHUB_CLIENT_SECRET === 'string' && env.GITHUB_CLIENT_SECRET.trim()
    && /^[1-9]\d{0,15}$/.test(String(env.GITHUB_OWNER_ID))
    && Number.isSafeInteger(Number(env.GITHUB_OWNER_ID))
    && typeof env.SESSION_SECRET === 'string' && env.SESSION_SECRET.trim().length >= 32)
}

function key(env) {
  return crypto.subtle.importKey('raw', utf8.encode(env.SESSION_SECRET),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

function cookie(name, value, seconds) {
  return name + '=' + value + '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=' + seconds
}

async function sign(env, origin, name, claims, seconds) {
  const payload = encode(utf8.encode(JSON.stringify({
    ...claims, origin, name, exp: now() + seconds
  })))
  const mac = await crypto.subtle.sign('HMAC', await key(env), utf8.encode(payload))
  return payload + '.' + encode(mac)
}

function readCookie(request, name) {
  const values = (request.headers.get('Cookie') || '').split(';').map(s => s.trim())
    .filter(s => s.startsWith(name + '='))
  if (values.length !== 1 || values[0].length > 2048) return null
  return values[0].slice(name.length + 1)
}

async function verify(request, env, name) {
  if (!configured(env)) return null
  const token = name === PAGES
    ? /^Bearer ([\w.-]{1,2048})$/i.exec(request.headers.get('Authorization') || '')?.[1]
    : readCookie(request, name)
  if (!token) return null
  if (!/^[\w-]+\.[\w-]{43}$/.test(token)) return null
  const [payload, mac] = token.split('.')
  try {
    const valid = await crypto.subtle.verify('HMAC', await key(env), decode(mac), utf8.encode(payload))
    if (!valid) return null
    const claims = JSON.parse(new TextDecoder().decode(decode(payload)))
    if (claims.name !== name || claims.origin !== new URL(request.url).origin
        || !Number.isSafeInteger(claims.exp) || claims.exp <= now()) return null
    return claims
  } catch {
    return null
  }
}

async function ownerClaims(env, pages, claims) {
  if (!claims || claims.role || claims.id !== String(env.GITHUB_OWNER_ID) || (pages && pages.href !== claims.pages)) return null
  if (claims.credential !== undefined) {
    const current = await env.DB.prepare('SELECT revision FROM admin_login WHERE user_id = ?')
      .bind(claims.id).first()
    if (!current || current.revision !== claims.credential) return null
  }
  return claims
}

export async function sessionClaims(request, env, pages) {
  return ownerClaims(env, pages, await verify(request, env, pages ? PAGES : SESSION))
}

export async function session(request, env, pages) {
  const decoded = await verify(request, env, pages ? PAGES : SESSION)
  if (decoded?.role === 'student') {
    if (pages || !decoded.credential || decoded.owner !== String(env.GITHUB_OWNER_ID)) return null
    const row = await env.DB.prepare(`SELECT id, username, course_ids FROM students
      WHERE id=? AND owner_id=? AND revision=? AND active=1 AND verifier IS NOT NULL`)
      .bind(decoded.id, decoded.owner, decoded.credential).first()
    return row ? { id: row.id, login: row.username, role: 'student', courseIds: JSON.parse(row.course_ids) } : null
  }
  const claims = await ownerClaims(env, pages, decoded)
  if (!claims) return null
  return { id: claims.id, login: claims.login }
}

// The database is authoritative for access. A student never carries grants in a token.
export async function studentSession(env, origin, id, revision) {
  const identity = { id, owner: String(env.GITHUB_OWNER_ID), role: 'student', credential: revision }
  const signed = await sign(env, origin, SESSION, identity, PAGES_SECONDS)
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie(SESSION, signed, PAGES_SECONDS) } })
}

// Admin sessions share the GitHub owner's profile but never confer GitHub verification.
export async function adminSession(env, origin, pages, login, credential) {
  const identity = { id: String(env.GITHUB_OWNER_ID), login, credential }
  if (pages) {
    const token = await sign(env, origin, PAGES, { ...identity, pages: pages.href }, PAGES_SECONDS)
    return Response.json({ token })
  }
  const signed = await sign(env, origin, SESSION, identity, PAGES_SECONDS)
  return Response.json({ ok: true }, { headers: { 'Set-Cookie': cookie(SESSION, signed, PAGES_SECONDS) } })
}

export async function exchange(request, env, origin, pages) {
  const identity = await redeemTicket(request, env, origin, pages)
  if (!identity || identity.id !== String(env.GITHUB_OWNER_ID)) {
    return Response.json({ error: 'The sign-in link is invalid or expired. Sign in again.' }, { status: 401 })
  }
  const token = await sign(env, origin, PAGES, { ...identity, githubAt: now(), pages: pages.href }, PAGES_SECONDS)
  return Response.json({ token })
}

function redirect(location, cookies) {
  const headers = new Headers({ Location: location })
  for (const item of cookies) headers.append('Set-Cookie', item)
  return new Response(null, { status: 303, headers })
}

export async function login(env, url, pages = null) {
  const state = random()
  const verifier = random()
  const challenge = encode(await crypto.subtle.digest('SHA-256', utf8.encode(verifier)))
  const authorize = new URL('https://github.com/login/oauth/authorize')
  authorize.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: url.origin + '/auth/callback',
    state, code_challenge: challenge, code_challenge_method: 'S256',
    scope: '', allow_signup: 'false'
  })
  const signed = await sign(env, url.origin, FLOW, { state, verifier, pages }, FLOW_SECONDS)
  return redirect(authorize.href, [cookie(FLOW, signed, FLOW_SECONDS)])
}

async function githubIdentity(env, origin, code, verifier) {
  const headers = { Accept: 'application/json', 'User-Agent': 'quiz-study' }
  const exchange = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', headers, redirect: 'manual', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code, code_verifier: verifier, redirect_uri: origin + '/auth/callback'
    })
  })
  if (!exchange.ok) throw new Error('Exchange failed')
  const token = await exchange.json()
  if (token.error || typeof token.access_token !== 'string' || !token.access_token) {
    throw new Error('No token')
  }
  const profile = await fetch('https://api.github.com/user', {
    headers: { ...headers, Authorization: 'Bearer ' + token.access_token },
    redirect: 'manual', signal: AbortSignal.timeout(10000)
  })
  if (!profile.ok) throw new Error('Identity unavailable')
  return profile.json()
}

export async function callback(request, env, url, target) {
  const clearFlow = cookie(FLOW, '', 0)
  const flow = await verify(request, env, FLOW)
  const pages = flow?.pages && target && flow.pages.href === target.href ? target : null
  const failed = reason => redirect((pages?.href || url.origin + '/') + '?auth=' + reason, [clearFlow])
  const params = url.searchParams
  if (!flow || (flow.pages && !pages) || params.getAll('state').length !== 1 || params.get('state') !== flow.state) {
    return failed('state')
  }
  const code = params.get('code')
  if (params.has('error') || !code || code.length > 1024 || params.getAll('code').length !== 1) {
    return failed('denied')
  }
  try {
    const user = await githubIdentity(env, url.origin, code, flow.verifier)
    if (!Number.isSafeInteger(user.id) || String(user.id) !== String(env.GITHUB_OWNER_ID)) {
      return failed('owner')
    }
    if (typeof user.login !== 'string' || !user.login || user.login.length > 100) {
      return failed('provider')
    }
    const identity = { id: String(user.id), login: user.login }
    if (pages) {
      const location = await issueTicket(env, url.origin, pages, flow.pages.challenge, identity)
      return redirect(location, [clearFlow])
    }
    const signed = await sign(env, url.origin, SESSION, { ...identity, githubAt: now() }, SESSION_SECONDS)
    return redirect(url.origin + '/', [clearFlow, cookie(SESSION, signed, SESSION_SECONDS)])
  } catch {
    // Do not reflect a provider response, auth code or token into a browser error.
    return failed('provider')
  }
}

export function logout() {
  const response = Response.json({ ok: true })
  response.headers.append('Set-Cookie', cookie(SESSION, '', 0))
  response.headers.append('Set-Cookie', cookie(FLOW, '', 0))
  return response
}
