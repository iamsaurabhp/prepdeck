import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

const worker = 'https://library.example/'
const pages = 'https://reader.example/prepdeck/'
const random = () => randomBytes(32).toString('base64url')

async function harness(t, href = worker) {
  const calls = [], redirects = [], events = []
  const original = globalThis.window
  const location = { href, get origin() { return new URL(this.href).origin },
    get hash() { return new URL(this.href).hash },
    replace: url => redirects.push(url) }
  const browser = {
    location,
    history: { replaceState(_state, _title, url) { location.href = new URL(url, location.href).href } },
    dispatchEvent: event => events.push(event.type),
    get localStorage() { throw Error('Unexpected persistent browser storage') },
    get sessionStorage() { throw Error('Unexpected session storage') }
  }
  browser.top = browser
  globalThis.window = browser
  t.after(() => {
    if (original === undefined) delete globalThis.window
    else globalThis.window = original
  })
  let handler = () => { throw Error('Unexpected request') }
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    calls.push({url, init})
    return handler(url, init)
  })
  const client = await import('../web/transport.js?test=' + random())
  return { browser, client, location, calls, redirects, events, reply: fn => { handler = fn } }
}

test('invite material is scrubbed before lookup, submitted once by POST and excluded from navigation', async t => {
  const token = random(), password = random()
  const {client, location, reply, redirects, calls} = await harness(t, worker + '#invite=' + token)
  assert.equal(client.takeInvite(), token)
  assert.equal(location.href, worker)
  assert.equal(client.takeInvite(), null)
  let saved
  reply((url, init) => {
    assert.equal(location.href, worker)
    assert.ok(!url.includes(token))
    if (url === '/api/session') return Response.json({local:false, user:null})
    assert.equal(init.method, 'POST')
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.credentials, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.equal(init.cache, 'no-store')
    assert.ok(!init.body.includes(password))
    const body = JSON.parse(init.body)
    if (url === '/api/student/inspect') {
      assert.deepEqual(body, {token})
      return Response.json({username:'learner', expiresAt: Date.now() + 60000})
    }
    assert.equal(url, '/api/student/accept')
    assert.deepEqual(Object.keys(body).sort(), ['proof', 'salt', 'token'])
    assert.equal(body.token, token)
    saved = body
    return Response.json({ok:true})
  })
  assert.equal((await client.inspectInvite(token)).username, 'learner')
  await assert.rejects(client.acceptInvite(token, 'too short'), /15 to 256/)
  await assert.rejects(client.acceptInvite(token, 'a'.repeat(257)), /15 to 256/)
  assert.equal(calls.length, 2)
  await client.acceptInvite(token, password)
  assert.deepEqual(redirects, [worker])
  const adminProof = await client.passwordProof(password, saved.salt)
  assert.notEqual(saved.proof, adminProof)
  reply((url, init) => {
    assert.ok(!init.body.includes(password))
    if (url === '/api/student/salt') {
      assert.deepEqual(JSON.parse(init.body), {username:'learner'})
      return Response.json({salt:saved.salt})
    }
    assert.equal(url, '/api/student/login')
    assert.deepEqual(JSON.parse(init.body), {username:'learner', proof:saved.proof})
    return Response.json({ok:true})
  })
  await client.studentSignIn(' learner ', password)
  assert.deepEqual(redirects, [worker, worker])
})

test('malformed or misplaced invitations cannot trigger an inspection or password request', async t => {
  const {client, calls, browser, location} = await harness(t)
  const token = random()
  for (const suffix of ['#invite=', '#invite=broken', '?invite=' + token,
    '#invite=' + token + '&invite=' + token, '#ticket=' + random() + '&invite=' + token]) {
    location.href = worker + suffix
    assert.throws(() => client.takeInvite())
    assert.equal(location.href, worker)
  }
  location.href = pages + '#invite=' + token
  browser.PREPDECK_API = worker
  assert.equal(client.studentLink(), worker + '#student')
  assert.throws(() => client.takeInvite())
  assert.equal(location.href, pages)
  await assert.rejects(client.studentSignIn('learner', random()))
  await assert.rejects(client.acceptInvite(token, random()))
  browser.PREPDECK_API = ''
  location.href = 'http://library.example/#invite=' + token
  assert.throws(() => client.takeInvite())
  browser.top = {}
  location.href = worker + '#invite=' + token
  assert.throws(() => client.takeInvite())
  await assert.rejects(client.inspectInvite(token))
  await assert.rejects(client.studentSignIn('learner', random()))
  assert.equal(calls.length, 0)
})

test('invitation cannot replace an existing profile, and cross-tab writes stay pinned to their account', async t => {
  const {client, reply, calls, events, redirects} = await harness(t)
  const id = 'student-' + random()
  reply(path => {
    assert.equal(path, '/api/session')
    return Response.json({local:false, user:{id}})
  })
  await assert.rejects(client.inspectInvite(random()), /already signed in/)
  await assert.rejects(client.acceptInvite(random(), random()), /Sign out/)
  assert.equal(calls.length, 1)
  reply((path, init) => {
    assert.equal(path, '/api/state/attempt/sample')
    assert.equal(init.headers.get('X-Prepdeck-User'), id)
    assert.equal(init.headers.get('Content-Type'), 'application/json')
    return Response.json({error:'Account changed'}, {status:401})
  })
  const denied = await client.request('/api/state/attempt/sample', {
    method:'PUT', headers:{ 'Content-Type':'application/json', 'X-Prepdeck-User':'other' }, body:'{}'
  })
  assert.equal(denied.status, 401)
  assert.deepEqual(events, ['prepdeck:expired'])
  reply(() => Response.json({ local:false, user:{id:'other'} }))
  assert.equal((await client.request('/api/session')).status, 401)
  assert.equal(redirects.length, 0)
})

test('invalid links, expired links and rate limits never disclose a raw server error or navigate', async t => {
  const {client, reply, redirects} = await harness(t)
  const token = random()
  reply(path => path === '/api/session' ? Response.json({local:false, user:null})
    : Response.json({error:token},{status:401}))
  await assert.rejects(client.inspectInvite(token), /expired or already used/)
  reply(() => Response.json({error:token}, {status:429}))
  await assert.rejects(client.studentSignIn('learner', random()), /Too many requests/)
  reply(() => Response.json({error:token}, {status:401}))
  await assert.rejects(client.studentSignIn('learner', random()), /Check your student username/)
  assert.deepEqual(redirects, [])
})

// Run the actual event handlers without a browser or external services.
async function entryScreen(t, href = worker) {
  const h = await harness(t, href)
  const account = await import('../web/account.js')
  const flags = new Map([['prepdeck:account:', 'settings']])
  const scope = {
    location: h.location, history: h.browser.history,
    sessionStorage: { getItem: key => flags.get(key) ?? null, setItem: (key, value) => flags.set(key, value),
      removeItem: key => flags.delete(key) }
  }
  for (const [key, value] of Object.entries(scope)) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable:true, value })
    t.after(() => prior ? Object.defineProperty(globalThis,key,prior) : delete globalThis[key])
  }
  const button = mode => ({
    dataset:{ mode }, classList:{ toggle() {}, add() {}, remove() {} },
    setAttribute(attr,value) { this[attr] = value }
  })
  const student = button('student'), admin = button('admin'), owner = button('github')
  const status = button(), submit = button()
  const field = () => ({ value:'', focus() {} })
  const form = {
    elements: { username:field(), password:field(), repeat:field() },
    querySelector: key => key === '[type=submit]' ? submit : null
  }
  const part = { querySelector: key => key === 'form' ? form : null,
    querySelectorAll: () => [], replaceChildren() { this.innerHTML = '' } }
  const targets = { form, '[role=status]':status, '#owner-login':owner,
    '.entry-help':{}, '.password-entry':part }
  const root = { querySelector: key => targets[key],
    querySelectorAll: key => key === '[data-mode]' ? [student,admin] :
      key === '[data-mode], #owner-login' ? [student,admin,owner] : [] }
  return { ...h, root, account, flags, student, admin, owner, status, part,
    fields:form.elements, submit:() => form.onsubmit({preventDefault(){}}) }
}

test('direct Student tab is independent of admin setup and stale session flags', async t => {
  const h = await entryScreen(t, worker + '#student')
  h.reply(path => {
    assert.equal(path, '/api/admin')
    return Response.json({salt:null})
  })
  await h.account.loginScreen(h.root, true, '')
  assert.equal(h.flags.size, 0)
  assert.equal(h.calls.length, 0)
  assert.equal(h.student['aria-pressed'], 'true')
  assert.equal(h.owner.hidden, true)
  assert.match(h.part.innerHTML, /Student sign-in/)
  await h.admin.onclick()
  assert.equal(h.admin['aria-pressed'], 'true')
  assert.equal(h.owner.hidden, false)
  assert.equal(h.part.hidden, true)
  await h.student.onclick()
  assert.equal(h.student['aria-pressed'], 'true')
  h.reply(path => {
    if (path === '/api/student/salt') return Response.json({salt:random()})
    assert.equal(path, '/api/student/login')
    return Response.json({error:'Invalid login'}, {status:401})
  })
  h.fields.username.value = 'reader'
  h.fields.password.value = random()
  await h.submit()
  assert.match(h.status.textContent, /student username/)
  assert.equal(h.fields.password.value, '')
  assert.equal(h.admin.disabled, false)
  assert.deepEqual(h.redirects, [])
})

test('Pages opens admin sign-in by default and redirects students to the trusted Worker', async t => {
  const h = await entryScreen(t, pages)
  h.browser.PREPDECK_API = worker
  Object.defineProperty(h.browser, 'sessionStorage', {value:globalThis.sessionStorage})
  h.reply(url => {
    assert.equal(url, worker + 'api/admin')
    return Response.json({salt:random()})
  })
  await h.account.loginScreen(h.root, true, '')
  assert.equal(h.admin['aria-pressed'], 'true')
  assert.equal(h.owner.hidden, false)
  assert.match(h.part.innerHTML, /Admin sign-in/)
  await h.student.onclick()
  assert.equal(h.owner.hidden, true)
  assert.ok(h.part.innerHTML.includes('href="' + worker + '#student"'))
  assert.doesNotMatch(h.part.innerHTML, /<form|type="password"/)
  assert.equal(h.calls.length, 1)
})

test('invite setup confirms passwords before submitting and clears credential fields', async t => {
  const token = random()
  const h = await entryScreen(t, worker + '#invite=' + token)
  h.reply((url, init) => {
    assert.equal(h.location.href, worker)
    if (url === '/api/session') return Response.json({user:null, local:false})
    assert.equal(JSON.parse(init.body).token, token)
    if (url === '/api/student/inspect') return Response.json({username:'reader'})
    assert.equal(url, '/api/student/accept')
    return Response.json({ok:true})
  })
  assert.equal(await h.account.prepareInvite(h.root), true)
  assert.equal(h.flags.size, 0)
  assert.match(h.root.innerHTML, /readonly value="reader"/)
  assert.ok(!h.root.innerHTML.includes(token))
  h.fields.password.value = random()
  h.fields.repeat.value = random()
  await h.submit()
  assert.match(h.status.textContent, /do not match/)
  assert.equal(h.calls.length, 2)
  h.fields.repeat.value = h.fields.password.value
  await h.submit()
  assert.equal(h.fields.password.value, '')
  assert.equal(h.fields.repeat.value, '')
  assert.equal(h.calls.length, 3)
  assert.deepEqual(h.redirects, [worker])
})
