import { api } from './api.js'
import { bankFile } from './bank-paths.js'
import { admin } from './admin.js'
import { classroom, studentAuth } from './students.js'
import { studentBank, studentShared } from './sharing.js'
import { callback, configured, exchange, login, logout, session, sessionInfo } from './auth.js'
import { allowPages, pagesChallenge, pagesClient, pagesTarget, preflight } from './pages.js'

const PUBLIC = /^\/(?:index\.html|[A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:js|css|svg|webmanifest|woff2|png|wasm))?$/
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
  "font-src 'self'", "img-src 'self' data: blob:", "worker-src 'self'",
  "connect-src 'self'", "frame-ancestors 'none'", "object-src 'none'",
  "form-action 'self'", "base-uri 'none'"
].join('; ')

function problem(status, message) {
  return Response.json({ error: message }, { status })
}

function secure(response, client, path = '') {
  const result = new Response(response.body, response)
  const h = result.headers
  // The asset binding may have supplied more permissive defaults.
  for (const name of [...h.keys()]) {
    if (name.toLowerCase().startsWith('access-control-')) h.delete(name)
  }
  if (client) {
    h.delete('Set-Cookie')
    allowPages(h, client)
  }
  // Only fixed public interface files can be reused by the PWA. The entry
  // page, service worker, configuration and every protected route stay fresh.
  const reusable = !client && response.status === 200 && PUBLIC.test(path) &&
    !['/', '/index.html', '/sw.js', '/client-config.js'].includes(path)
  h.set('Cache-Control', reusable ? 'private, no-cache' : 'private, no-store')
  if (reusable) h.set('X-Prepdeck-Asset', 'public')
  h.set('CDN-Cache-Control', 'no-store')
  // Preserve the stricter sandbox attached to individually uploaded study images.
  if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', CSP)
  h.set('Strict-Transport-Security', 'max-age=31536000')
  h.set('Referrer-Policy', 'no-referrer')
  h.set('Cross-Origin-Resource-Policy', 'same-origin')
  h.set('X-Frame-Options', 'DENY')
  h.set('X-Content-Type-Options', 'nosniff')
  h.set('X-Robots-Tag', 'noindex, nofollow')
  h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()')
  return result
}

function sameOrigin(request, url, write) {
  const origin = request.headers.get('Origin')
  const site = request.headers.get('Sec-Fetch-Site')
  if (site && site !== 'same-origin' && site !== 'none') return false
  return origin === url.origin || (!write && origin === null)
}

async function asset(env, request, url) {
  // Do not pass cookies, origin overrides, or user query strings to asset storage.
  const response = await env.ASSETS.fetch(new Request(url.origin + url.pathname, {
    method: request.method, redirect: 'manual'
  }))
  if (url.pathname.startsWith('/bank/') && response.status >= 300 && response.status < 400) {
    return problem(404, 'File not found.')
  }
  return response.status === 404 ? problem(404, 'File not found.') : response
}

async function route(request, env, url, target, client) {
  const path = url.pathname
  const method = request.method
  const read = method === 'GET' || method === 'HEAD'
  const wrongMethod = () => problem(405, 'Method not allowed.')
  if (url.protocol !== 'https:') return problem(400, 'Use HTTPS to open this app.')
  if (env.APP_ORIGIN && env.APP_ORIGIN.replace(/\/$/, '') !== url.origin) {
    return problem(403, 'Use the configured app address.')
  }
  if (PUBLIC.test(path)) return read ? asset(env, request, url) : wrongMethod()

  if (client && method === 'OPTIONS') return preflight(request)
  if (path === '/auth/exchange') {
    if (!client) return problem(403, 'Use the configured Pages site.')
    if (method !== 'POST') return wrongMethod()
    if (!configured(env)) return problem(503, 'GitHub sign-in has not been configured.')
    return exchange(request, env, url.origin, client)
  }
  let start = null
  if (path === '/auth/login' && (url.searchParams.has('pages') || url.searchParams.has('challenge'))) {
    start = pagesChallenge(request, url, target)
    if (!start) return problem(400, 'Invalid Pages sign-in request.')
  }
  if (path !== '/auth/callback' && !start && !client && !sameOrigin(request, url, !read)) {
    return problem(403, 'A same-origin request is required.')
  }
  if (path === '/auth/logout') return method === 'POST' ? logout(request, env, client) : wrongMethod()
  if (path.startsWith('/api/student/')) {
    if (!configured(env)) return problem(503, 'Sign-in is unavailable.')
    if (client) return problem(403, 'Open the private study site to sign in with your invitation account.')
    return studentAuth(request, env, url)
  }
  if (path === '/api/admin' || path === '/api/admin/login') {
    if (!configured(env)) return problem(503, 'Owner sign-in is unavailable.')
    return admin(request, env, url, client)
  }
  if (path === '/auth/login' || path === '/auth/callback') {
    if (method !== 'GET') return wrongMethod()
    if (!configured(env)) return problem(503, 'GitHub sign-in has not been configured.')
    return path === '/auth/login' ? login(env, url, start) : callback(request, env, url, target)
  }
  if (path === '/api/session') {
    if (method !== 'GET') return wrongMethod()
    const info = await sessionInfo(request, env, client)
    const headers = info ? { 'X-Prepdeck-Session-Expires': String(info.expiresAt) } : {}
    return Response.json({ user: info?.user ?? null, local: false, configured: configured(env) }, { headers })
  }
  const bank = path.startsWith('/bank/')
  if (!bank && !path.startsWith('/api/')) return problem(404, 'Not found.')
  const user = await session(request, env, client)
  if (!user) return problem(401, 'Please sign in to Prepdeck.')
  // A direct-site cookie can change in another tab. Never send queued writes
  // or study data to the wrong profile when a browser switches accounts.
  const expected = request.headers.get('X-Prepdeck-User')
  if (expected !== null && expected !== user.id) return problem(401, 'Account changed. Please reload this tab.')
  const student = user.role === 'student'
  const permissions = student ? user.access?.permissions : null
  const editor = permissions?.editCourses === true
  if (path === '/api/students') {
    if (student ? !permissions?.manageUsers && !permissions?.viewResults : user.id !== String(env.GITHUB_OWNER_ID))
      return problem(403, 'User management or results permission required.')
    return classroom(request, env, url, user)
  }
  if (bank) {
    if (!read) return wrongMethod()
    if (!bankFile(path.slice('/bank/'.length))) return problem(404, 'File not found.')
    return student && !editor ? studentBank(request, env, url, user, asset) : asset(env, request, url)
  }
  if (student) {
    // An editor may touch shared teaching material, never the owner's study
    // profile. The data layer selects the scope for each permitted operation.
    if (editor && (/^\/api\/(?:state|versions)\/(?:course|test|question)\/[A-Za-z0-9._:-]+$/.test(path) ||
        path === '/api/state/profile/course-order' || path.startsWith('/api/images/'))) {
      return api(request, env, user.id, user)
    }
    if (path.startsWith('/api/images/') || path.startsWith('/api/versions/')) {
      if (method !== 'GET') return problem(403, 'Course editing permission required.')
      // Only a validated, referenced upload can trigger this clean GET.
      return studentShared(request, env, url, user, () =>
        api(new Request(url.origin + path), env, String(env.GITHUB_OWNER_ID)))
    }
    if (!(path === '/api/state' || /^\/api\/state\/(?:attempt|bookmark|settings)\/[A-Za-z0-9._:-]+$/.test(path))) {
      return problem(403, 'You may only change your own study data.')
    }
    return api(request, env, user.id, user)
  }
  if (client) {
    // Forward an internal request only after validating the exact Pages origin
    // and its independent bearer. No browser credentials reach the data layer.
    const headers = new Headers()
    for (const name of ['Content-Type', 'Content-Length', 'If-None-Match']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name))
    }
    return api(new Request(request, { headers }), env, user.id)
  }
  return api(request, env, user.id)
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const target = pagesTarget(env, url.origin)
    const client = pagesClient(request, url, target)
    try {
      return secure(await route(request, env, url, target, client), client, url.pathname)
    } catch {
      return secure(problem(500, 'The request could not be completed. Please try again.'), client)
    }
  }
}
