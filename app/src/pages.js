// A separately hosted Pages client is opt-in. Never derive the redirect from a request.
export function pagesTarget(env, origin) {
  // Bindings can be JSON booleans or strings. Unknown values must not
  // reactivate an old Pages origin after switching to direct sign-in.
  const direct = env.PREPDECK_DIRECT_ONLY
  if (direct !== undefined && direct !== false && direct !== 'false') return null
  if (typeof env.PAGES_URL !== 'string' || !env.PAGES_URL) return null
  try {
    const target = new URL(env.PAGES_URL)
    if (target.protocol !== 'https:' || target.origin === origin || target.username || target.password
      || /[\s\\*?#]/.test(env.PAGES_URL) || !/^\/[a-zA-Z0-9._~/-]*$/.test(target.pathname)) return null
    return target
  } catch {
    return null
  }
}

// Only these endpoints are exposed to the Pages origin. OAuth routes are navigations.
export function pagesClient(request, url, target) {
  return target && request.headers.get('Origin') === target.origin
    && /^\/(?:api\/|bank\/|auth\/(?:exchange|logout)$)/.test(url.pathname) ? target : null
}

export function allowPages(headers, target) {
  headers.set('Access-Control-Allow-Origin', target.origin)
  headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, If-None-Match')
  headers.set('Access-Control-Expose-Headers', headers.has('X-Prepdeck-Session-Expires')
    ? 'ETag, X-Prepdeck-Session-Expires' : 'ETag')
  headers.set('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, OPTIONS')
  headers.append('Vary', 'Origin')
  // No Access-Control-Allow-Credentials. The Pages client uses a limited bearer.
}

export function preflight(request) {
  const method = request.headers.get('Access-Control-Request-Method')
  const headers = request.headers.get('Access-Control-Request-Headers') || ''
  const ok = ['GET', 'HEAD', 'PUT', 'POST'].includes(method)
    && (!headers || headers.split(',').every(h => /^(content-type|authorization|if-none-match)$/i.test(h.trim())))
  return new Response(null, { status: ok ? 204 : 403 })
}

const utf8 = new TextEncoder()
const seconds = () => Math.floor(Date.now() / 1000)
const base64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const hash = async value => base64url(await crypto.subtle.digest('SHA-256', utf8.encode(value)))
// A canonical base64url encoding of 32 bytes has two zero padding bits.
const valid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)

export function pagesChallenge(request, url, target) {
  if (!target) return null
  const mode = request.headers.get('Sec-Fetch-Mode')
  const origin = request.headers.get('Origin')
  const destination = request.headers.get('Sec-Fetch-Dest')
  // Top-level GET navigations normally omit Origin.
  if ((mode && mode !== 'navigate') || (origin && origin !== target.origin)
      || (destination && destination !== 'document')) return null
  const params = url.searchParams
  const challenge = params.get('challenge')
  if (params.getAll('pages').length !== 1 || params.get('pages') !== '1'
      || params.getAll('challenge').length !== 1 || !valid(challenge)) return null
  return { href: target.href, challenge }
}

// Bind each digest to the same two deployments, even if a D1 database is shared.
const digest = (origin, target, ticket) => hash(JSON.stringify([origin, target.href, ticket]))
export async function issueTicket(env, origin, target, challenge, identity) {
  const ticket = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const key = await digest(origin, target, ticket)
  const now = seconds()
  await env.DB.prepare('DELETE FROM pages_tickets WHERE expires_at <= ?').bind(now).run()
  await env.DB.prepare('INSERT INTO pages_tickets (digest, challenge, user_id, login, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(key, challenge, identity.id, identity.login, now + 90).run()
  return target.href + '#ticket=' + ticket
}

export async function payload(request, limit = 1024) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
      || Number(request.headers.get('Content-Length')) > limit || !request.body) return null
  const reader = request.body.getReader()
  const data = new Uint8Array(limit)
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return JSON.parse(new TextDecoder().decode(data.subarray(0, offset)))
      if (offset + value.length > data.length) {
        reader.cancel().catch(() => {})
        return null
      }
      data.set(value, offset)
      offset += value.length
    }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

export async function redeemTicket(request, env, origin, target) {
  const input = await payload(request)
  if (!valid(input?.ticket) || !valid(input?.verifier)) return null
  const key = await digest(origin, target, input.ticket)
  const challenge = await hash(input.verifier)
  // A concurrent second request cannot win the same ticket.
  const row = await env.DB.prepare('DELETE FROM pages_tickets ' +
    'WHERE digest = ? AND challenge = ? AND user_id = ? AND expires_at > ? RETURNING user_id, login')
    .bind(key, challenge, String(env.GITHUB_OWNER_ID), seconds()).first()
  return row ? { id: String(row.user_id), login: row.login } : null
}
