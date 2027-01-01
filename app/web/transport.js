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
export const studentLink = () => (backend() || '') + '/#student'

const directory = () => new URL('.', window.location.href).href
export const storageScope = () => split()?encodeURIComponent(directory()+'|'+backend())+':':''
const encode = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const validProof = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(value)
const validToken = value => typeof value === 'string' && value.length <= 8192 &&
  /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(value)
const loginError = () => new Error('Sign-in could not be completed. Please start again in this tab.')
let flow = 0
let directUser = ''
// An interrupted revocation can only be retried on its original origin from
// this locked document. Never write this credential back to browser storage.
let revoking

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
  if (!origin) {
    // A cookie can change in another tab. Bind this tab's requests to the
    // account that loaded its records, including any offline writes.
    if (directUser) {
      const headers = new Headers(init.headers)
      headers.set('X-Prepdeck-User', directUser)
      init = { ...init, headers, referrerPolicy:'same-origin', redirect:'error' }
    }
    const response = await fetch(path, init)
    if (path === '/api/session' && response.ok) {
      const info = await response.clone().json().catch(() => null)
      if (info?.local === false && info.user?.id && !directUser) directUser = String(info.user.id)
      if (directUser && directUser !== info?.user?.id) {
        window.dispatchEvent?.(new Event('prepdeck:expired'))
        return Response.json({error:'The active account changed. Reload to continue.'}, {status:401})
      }
    } else if (directUser && response.status === 401) {
      window.dispatchEvent?.(new Event('prepdeck:expired'))
    }
    return response
  }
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
export async function passwordProof(password, salt, role = 'admin') {
  if (!validProof(salt)) throw new Error('Password sign-in is unavailable. Please try again.')
  const utf8 = new TextEncoder()
  const source = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits'])
  const prefix = role === 'student' ? 'prepdeck-student-v1:' : 'prepdeck-admin-v1:'
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: utf8.encode(prefix + salt)
  }, source, 256)
  return encode(bits)
}

// Student credentials are handled by the Worker directly. No invitation,
// password or proof enters Pages, the sync queue or browser storage.
function directStudent() {
  const url = new URL(window.location.href)
  const secure = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')
  if (backend() || window.top !== window || !secure) {
    throw new Error('Open the original student link in its own secure tab.')
  }
  if (directUser) throw new Error('Sign out of your current account before continuing.')
}
async function studentPost(action, body) {
  directStudent()
  const res = await fetch('/api/student/' + action, {
    method:'POST', mode:'same-origin', credentials:'same-origin', redirect:'error',
    cache:'no-store', referrerPolicy:'same-origin', signal:AbortSignal.timeout(18000),
    headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
  })
  const data = await res.json().catch(() => null)
  if (res.status === 429) throw new Error('Too many requests. Wait a few minutes and try again.')
  if (!res.ok || !data) {
    if (res.status === 409) throw new Error('Another account is signed in. Sign out in Settings before continuing.')
    if (res.status >= 500) throw new Error('Sign-in is temporarily unavailable. Please try again later.')
    if (action === 'inspect' || action === 'accept') throw new Error('This invitation is invalid, expired or already used. Ask your admin for a new link.')
    throw new Error('Check your student username and password and try again.')
  }
  return data
}

export function takeInvite() {
  if (!globalThis.window?.location) return null
  const url = new URL(window.location.href)
  const fragment = url.hash.slice(1)
  if (!new URLSearchParams(fragment).has('invite') && !url.searchParams.has('invite')) return null
  const token = /^invite=([\w-]{43})$/.exec(fragment)?.[1]
  // A malformed, duplicate or misplaced token should also be stripped.
  const misplaced = !!url.search
  url.hash = url.search = ''
  window.history.replaceState(null, '', url.href)
  if (!validProof(token) || misplaced) throw new Error('Open the complete invitation link from your admin.')
  directStudent()
  return token
}

export async function inspectInvite(token) {
  if (!validProof(token)) throw loginError()
  directStudent()
  const res = await request('/api/session', {cache:'no-store', redirect:'error', signal:AbortSignal.timeout(18000)})
  if (!res.ok) throw new Error('Couldn’t check your current account. Reopen the invitation to try again.')
  const session = await res.json()
  if (session?.user) throw new Error('You’re already signed in on this browser. Sign out in Settings, then reopen your invitation in a new tab.')
  if (session?.local !== false) throw new Error('Open your invitation on the online study site.')
  const result = await studentPost('inspect', {token})
  if (typeof result.username !== 'string' || !/^[A-Za-z0-9._-]{3,40}$/.test(result.username)) throw loginError()
  return result
}

export async function acceptInvite(token, password) {
  directStudent()
  if (!validProof(token)) throw loginError()
  if (Array.from(password.trim()).length < 15 || password.length > 256) {
    throw new Error('Use 15 to 256 characters for your password.')
  }
  const current = ++flow
  const salt = encode(crypto.getRandomValues(new Uint8Array(32)))
  const proof = await passwordProof(password, salt, 'student')
  if (current !== flow) return
  const result = await studentPost('accept', {token, salt, proof})
  if (!result.ok) throw loginError()
  if (current === flow) window.location.replace(directory())
}

export async function studentSignIn(username, password) {
  username = username.trim()
  const current = ++flow
  const { salt } = await studentPost('salt', {username})
  if (current !== flow) return
  const proof = await passwordProof(password, salt, 'student')
  if (current !== flow) return
  const result = await studentPost('login', {username, proof})
  if (!result.ok) throw loginError()
  if (current === flow) window.location.replace(directory())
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
    cache:'no-store', redirect:'error', referrerPolicy:origin ? 'no-referrer' : 'same-origin' }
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

export async function signOut(expectedUser = directUser) {
  const origin = backend()
  ++flow
  const init = {method:'POST', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(10000)}
  let response
  if (origin) {
    const session = tab(origin)
    const token = session.get('token')
    session.forget('verifier')
    session.forget('token')
    if (validToken(token)) revoking = { origin, token }
    if (revoking?.origin === origin) {
      response = await remote(origin, '/auth/logout', init, revoking.token)
      if (response.ok) revoking = null
    }
  } else {
    const headers = expectedUser ? { 'X-Prepdeck-User':expectedUser } : {}
    response = await fetch('/auth/logout', { ...init, headers, mode:'same-origin', credentials:'same-origin' })
    // The cookie now belongs to a different account. Never sign that user out.
    if (response.status === 409) return false
  }
  if (response && !response.ok) throw new Error('Sign-out failed. Please retry.')
  window.location.replace(directory())
  return true
}
