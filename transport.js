// The default server uses its own session cookie. The optional Pages client
// sends only a per-tab bearer to one explicitly configured HTTPS origin.
function backend() {
  const configured = globalThis.window?.PREPDECK_API
  if (configured === undefined || configured === '') return ''
  if (typeof configured === 'string' && /^https:\/\/[^/?#\\@\s]+\/?$/.test(configured)) {
    try {
      const url = new URL(configured)
      if (url.origin !== window.location.origin && url.pathname === '/') return url.origin
    } catch {}
  }
  throw new Error('Configure the Pages client with the HTTPS origin of the private server.')
}

export const split = () => !!backend()

const directory = () => new URL('.', window.location.href).href
export const storageScope = () => split()?encodeURIComponent(directory()+'|'+backend())+':':''
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const validProof = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)
const validToken = value => typeof value === 'string' && value.length <= 8192 &&
  /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(value)
const loginError = () => new Error('Sign-in could not be completed. Please start again in this tab.')
let flow = 0

function tab(origin) {
  const prefix = 'prepdeck:auth:' + origin + ':' + directory() + ':'
  const storage = window.sessionStorage
  return {
    get: key => storage.getItem(prefix + key),
    put: (key, value) => storage.setItem(prefix + key, value),
    forget: key => storage.removeItem(prefix + key)
  }
}

function remote(origin, path, init, token) {
  const headers = new Headers(init.headers)
  headers.delete('Cookie')
  headers.delete('Authorization')
  if (token) headers.set('Authorization', 'Bearer ' + token)
  return fetch(origin + path, {
    ...init, headers, mode: 'cors', credentials: 'omit', redirect: 'error',
    cache: 'no-store', referrerPolicy: 'no-referrer'
  })
}

export async function request(path, init = {}) {
  // Every caller supplies a local path, never an absolute URL. Exclude encoded
  // separators, dot segments, query strings and protocol-relative destinations.
  if (typeof path !== 'string' || !/^\/(?:api|bank|auth)\/[a-zA-Z0-9._:-]+(?:\/[a-zA-Z0-9._:-]+)*$/.test(path)
      || path.split('/').some(part => part === '.' || part === '..')) {
    throw new Error('Unrecognized study resource path.')
  }
  const origin = backend()
  if (!origin) return fetch(path, init)
  if (path.startsWith('/auth/')) throw new Error('Use the sign-in controls to manage your session.')
  const session = tab(origin)
  const token = session.get('token')
  if (token !== null && !validToken(token)) {
    session.forget('token')
    throw loginError()
  }
  const response = await remote(origin, path, init, token)
  // The session endpoint reports expiration with a successful anonymous reply.
  // Keep the caller's response body intact and ignore late replies from old tabs.
  if (token) {
    const anonymous = path === '/api/session' && response.ok &&
      !(await response.clone().json().catch(() => null))?.user
    if ((response.status === 401 || anonymous) && session.get('token') === token) {
      session.forget('token')
      window.dispatchEvent?.(new Event('prepdeck:expired'))
    }
  }
  return response
}

// This derived value is a login credential. Keep it out of URLs, storage,
// progress exports and the offline retry queue.
export async function passwordProof(password, salt) {
  if (!validProof(salt)) throw new Error('Password sign-in is unavailable. Use GitHub to set it up.')
  const utf8 = new TextEncoder()
  const source = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: utf8.encode('prepdeck-admin-v1:' + salt)
  }, source, 256)
  return encode(bits)
}

export async function adminSignIn(username, password, salt) {
  const origin = backend()
  if (window.top && window.top !== window) throw new Error('Open Prepdeck in its own tab.')
  const current = ++flow
  const proof = await passwordProof(password, salt)
  if (current !== flow) return
  const path = '/api/admin/login'
  const init = { method:'POST', headers:{ 'Content-Type':'application/json' },
    signal:AbortSignal.timeout(18000), body:JSON.stringify({ username:username.trim(), proof }),
    cache:'no-store', redirect:'error', referrerPolicy:'no-referrer' }
  const response = origin ? await remote(origin, path, init) : await fetch(path, init)
  const result = await response.json().catch(() => null)
  if (current !== flow) return
  if (!response.ok) throw new Error(result?.error || 'Sign-in failed. Please try again.')
  if (origin) {
    if (!validToken(result?.token)) throw loginError()
    const session = tab(origin)
    session.forget('verifier')
    session.put('token', result.token)
  } else if (!result?.ok) throw loginError()
  window.location.replace(directory())
}

export async function signIn() {
  const origin = backend()
  if (window.top && window.top !== window) throw new Error('Open this app in its own browser tab to sign in.')
  if (!origin) return window.location.assign('/auth/login')
  const current = ++flow
  const session = tab(origin)
  session.forget('token')
  session.forget('verifier')
  const verifier = encode(crypto.getRandomValues(new Uint8Array(32)))
  const challenge = encode(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  if (current !== flow) return
  session.put('verifier', verifier)
  window.location.assign(origin + '/auth/login?pages=1&challenge=' + challenge)
}

export async function prepare() {
  if (!globalThis.window?.location) return
  const url = new URL(window.location.href)
  const fragment = url.hash.slice(1)
  const hasTicket = new URLSearchParams(fragment).has('ticket')
  if (hasTicket) {
    // Remove even a malformed or repeated ticket before any asynchronous work.
    url.hash = ''
    window.history.replaceState(window.history.state, '', url.href)
  }
  const origin = backend()
  if (!origin) {
    if (hasTicket) throw loginError()
    return
  }
  const session = tab(origin)
  if (!hasTicket) {
    if (url.searchParams.has('auth')) {
      session.forget('verifier')
      session.forget('token')
    }
    return
  }
  const current = ++flow
  const verifier = session.get('verifier')
  session.forget('verifier')
  session.forget('token')
  const ticket = /^ticket=([a-zA-Z0-9_-]+)$/.exec(fragment)?.[1]
  if (!validProof(ticket) || !validProof(verifier) || url.searchParams.has('auth')) throw loginError()
  const response = await remote(origin, '/auth/exchange', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticket, verifier }), signal: AbortSignal.timeout(18000)
  })
  if (!response.ok) throw loginError()
  const result = await response.json().catch(() => null)
  if (!validToken(result?.token)) throw loginError()
  if (current === flow) session.put('token', result.token)
}

export async function signOut() {
  const origin = backend()
  ++flow
  if (origin) {
    const session = tab(origin)
    session.forget('verifier')
    session.forget('token')
  } else {
    const response = await request('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(18000) })
    if (!response.ok) throw new Error('Sign-out failed. Please retry.')
  }
  window.location.replace(directory())
}
