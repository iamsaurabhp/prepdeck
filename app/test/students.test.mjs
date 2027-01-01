import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { openDatabase } from '../scripts/d1-local.mjs'
import worker from '../src/worker.js'
import { issueTicket } from '../src/pages.js'
import { newAttempt, score } from '../web/engine.js'

// All identities, study material, browser sessions and SQLite rows live only in this test.
const host = 'https://study.example'
const pages = new URL('https://owner.github.io/prepdeck/')
const identity = { login:'teacher', id:'307' }
const bytes = () => randomBytes(32).toString('base64url')
const secrets = () => ({ salt:bytes(), proof:bytes() })
const courses = ['alpha','beta'].map(id => ({
  id, title:id, examCode:id.toUpperCase(), instructor:'Instructor',
  tests:[{ id:id+'-01', title:'Test', kind:'practice', number:1, questionCount:1,
    questionsFile:'questions/'+id+'/01.json', solutionsFile:'solutions/'+id+'/01.json' }]
}))
const question = { id:'alpha-01-q01', key:['A'], domain:'Functions' }
const statePath = '/api/state/settings/preferences'
const preference = theme => ({ version:0, value:{ theme, size:10, favorite:'' } })
const rosterPath = '/api/students'
const create = (username, courseIds=[]) => ({ action:'create', username, courseIds })

test('archived assignments alone cannot enable saving access or trigger a sign-out', async t => {
  const {students} = await import('../web/students.js')
  const person = {id:'learner',username:'learner',active:true,enrolled:true,completed:0,courseIds:['alpha','archived']}
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    assert.equal(path,'/api/students')
    assert.equal(init.method,undefined)
    return Response.json({courses,students:[person]})
  })
  const submit = {}, search = {value:''}
  const labels = courses.map(c=>({
    textContent:c.title,input:{value:c.id,checked:c.id==='alpha'},querySelector(){return this.input}
  }))
  const form = {
    elements:{only:{checked:false}},
    querySelectorAll:()=>labels,
    querySelector:s=>s==='[type=submit]'?submit:s==='[type=search]'?search:{focus(){}}
  }
  const dialog = {querySelector:()=>form,addEventListener(){},setAttribute(){}}
  const root = {}
  await students(root,{modal:()=>dialog})
  const button={dataset:{student:'access'},closest:()=>({dataset:{index:'0'}})}
  await root.onclick({target:{closest:()=>button}})
  assert.match(form.innerHTML,/One assigned course is unavailable/)
  assert.equal(submit.disabled,true)
  labels[1].input.checked=true
  form.oninput()
  assert.equal(submit.disabled,false)
  labels[1].input.checked=false
  form.oninput()
  assert.equal(submit.disabled,true)
})

function client(env, headers={}) {
  async function send(path, method='GET', data, extra={}) {
    const request = new Request(host + path, {
      method, headers:{ Origin:host, ...(data && {'Content-Type':'application/json'}), ...headers, ...extra },
      body:JSON.stringify(data)
    })
    const res = await worker.fetch(request, env, {})
    assert.match(res.headers.get('Cache-Control'), /no-store/)
    return res
  }
  const get = async path => (await expect(send(path), 200)).json()
  const post = (path, data) => send(path, 'POST', data)
  return {
    send, get, post,
    roster: () => get(rosterPath),
    change: body => post(rosterPath, body),
    inspect: token => post('/api/student/inspect', {token}),
    accept: (token, data) => post('/api/student/accept', {token,...data}),
    login: (username, proof) => post('/api/student/login', {username,proof}),
    salt: username => post('/api/student/salt', {username})
  }
}

async function expect(promise, status) {
  const res = await promise
  assert.equal(res.status, status)
  return res
}

function cookie(res, name='session') {
  const raw = res.headers.getSetCookie().find(value => value.startsWith('__Host-quiz_'+name+'='))
  assert.match(raw, /; Secure; HttpOnly; SameSite=Lax/)
  return raw.split(';')[0]
}

async function signed(env, response) {
  const res = await expect(response, 200)
  assert.deepEqual(await res.json(), {ok:true})
  return client(env, { Cookie:cookie(res) })
}

async function setup(t) {
  const DB = openDatabase(':memory:')
  t.after(() => DB.close())
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({access_token:'stub'})
    if (url === 'https://api.github.com/user') return Response.json({ ...identity, id:Number(identity.id) })
    throw new Error('No external requests allowed')
  })
  const env = {
    DB, APP_ORIGIN:host, PAGES_URL:pages.href, GITHUB_OWNER_ID:identity.id,
    GITHUB_CLIENT_ID:'stub-client', GITHUB_CLIENT_SECRET:bytes(), SESSION_SECRET:bytes(),
    ASSETS:{ async fetch(req) {
      assert.equal(req.headers.has('Cookie'), false)
      const path = new URL(req.url).pathname
      if (path === '/bank/catalog.json') return Response.json({ schemaVersion:1, courses })
      if (path === '/bank/grading/alpha.json') return Response.json({
        courseId:'alpha', questions:{ [question.id]:['alpha-01', question.domain, question.key, ['A','B']] }
      })
      if (path === '/bank/questions/alpha/01.json') return Response.json({ questions:[question] })
      if (path === '/bank/solutions/alpha/01.json') return Response.json({ solutions:[{ questionId:question.id }] })
      return new Response(null, {status:404})
    } }
  }
  const guest = client(env)
  const start = await guest.send('/auth/login')
  const state = new URL(start.headers.get('Location')).searchParams.get('state')
  const callback = await guest.send('/auth/callback?code=stub&state='+state, 'GET', undefined, { Cookie:cookie(start,'oauth') })
  const owner = client(env, { Cookie:cookie(callback) })
  return {env, owner, guest}
}

async function invitation(owner, body) {
  const {inviteUrl,expiresAt} = await (await expect(owner.change(body),200)).json()
  const url = new URL(inviteUrl)
  assert.equal(url.origin,host)
  assert.equal(url.search,'')
  assert.match(url.hash,/^#invite=[\w-]{43}$/)
  assert.ok(expiresAt > Date.now())
  return {token:url.hash.slice('#invite='.length),expiresAt}
}

async function enroll(ctx, username, courseIds=[]) {
  const {token} = await invitation(ctx.owner,create(username,courseIds))
  const data = secrets()
  const student = await signed(ctx.env,ctx.guest.accept(token,data))
  const {user} = await student.get('/api/session')
  assert.equal(user.role,'student')
  assert.deepEqual(user.courseIds,courseIds)
  return {student,id:user.id,...data}
}

test('only the owner can create students, including from the configured Pages frontend', async t => {
  const {env,guest,owner} = await setup(t)
  await expect(guest.send(rosterPath),401)
  await expect(guest.change(create('jess')),401)
  const verifier = bytes()
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const ticket = new URL(await issueTicket(env,host,pages,challenge,identity)).hash.slice('#ticket='.length)
  const page = client(env,{Origin:pages.origin})
  const {token} = await (await expect(page.post('/auth/exchange',{ticket,verifier}),200)).json()
  const teacher = client(env,{Origin:pages.origin,Authorization:'Bearer '+token})
  const initial = await teacher.roster()
  assert.deepEqual(initial.students,[])
  assert.deepEqual(initial.courses.map(c => c.id),['alpha','beta'])
  for (const body of [create('adMin'),create('ab'),create('jess',['other']),create('jess',['alpha','alpha'])]) {
    await expect(teacher.change(body),400)
  }
  await expect(owner.send('/api/admin','PUT',{username:'supervisor',...secrets()}),200)
  await expect(owner.change(create('Supervisor')),409)
  const invite = await invitation(teacher,create('Jess',['alpha']))
  await expect(teacher.change(create('JESS')),409)
  await expect(owner.send('/api/admin','PUT',{username:'jess',...secrets()}),409)
  await expect(page.inspect(invite.token),403)
  await expect(owner.accept(invite.token,secrets()),409)
  const roster = await owner.roster()
  assert.equal(roster.students.length,1)
  assert.equal(roster.students[0].enrolled,false)
  assert.equal(roster.students[0].inviteExpiresAt,invite.expiresAt)
  assert.ok(!JSON.stringify(roster).includes(invite.token))
  const {invite_hash} = await env.DB.prepare('SELECT invite_hash FROM students').first()
  assert.notEqual(invite_hash,invite.token)
  assert.ok(!JSON.stringify(roster).includes(invite_hash))
})

test('one invitation works once even with two simultaneous redemptions and never grants admin rights', async t => {
  const {env,guest,owner} = await setup(t)
  const {token,expiresAt} = await invitation(owner,create('jess'))
  assert.deepEqual(await (await expect(guest.inspect(token),200)).json(),{username:'jess',expiresAt})
  await expect(guest.accept(token,{salt:bytes()}),400)
  const data = secrets()
  const responses = await Promise.all([guest.accept(token,data),guest.accept(token,data)])
  assert.deepEqual(responses.map(r => r.status).sort(), [200,410])
  const student = await signed(env,responses.find(r => r.ok))
  await expect(guest.inspect(token),410)
  await expect(guest.accept(token,data),410)
  await expect(student.send(rosterPath),403)
  await expect(student.change(create('someone')),403)
  await expect(student.send('/api/admin','PUT',{username:'owner2',...secrets()}),403)
  assert.deepEqual(await student.get('/api/admin'), {salt:null})
  const {students} = await owner.roster()
  assert.equal(students[0].enrolled,true)
  assert.equal(students[0].inviteExpiresAt,null)
  const saved = await env.DB.prepare('SELECT invite_hash,verifier FROM students').first()
  assert.equal(saved.invite_hash,null)
  assert.notEqual(saved.verifier,data.proof)
  for (const key of [token,data.proof,data.salt,saved.verifier]) assert.ok(!JSON.stringify(students).includes(key))
})

test('expired, replaced and suspended invitations cannot be used', async t => {
  const {owner,guest} = await setup(t)
  const first = await invitation(owner,create('jess'))
  const [{id}] = (await owner.roster()).students
  const replacement = await invitation(owner,{action:'invite',id})
  await expect(guest.accept(first.token,secrets()),410)
  await expect(guest.inspect(replacement.token),200)
  await expect(owner.change({action:'status',id,active:false}),200)
  await expect(owner.change({action:'invite',id}),409)
  await expect(owner.change({action:'status',id,active:true}),200)
  await expect(guest.accept(replacement.token,secrets()),410)
  const last = await invitation(owner,{action:'invite',id})
  t.mock.method(Date,'now',()=>last.expiresAt)
  await expect(guest.inspect(last.token),410)
  await expect(guest.accept(last.token,secrets()),410)
})

test('course changes, suspension and password resets revoke prior cookies while retaining progress', async t => {
  const ctx = await setup(t)
  const {owner,guest,env} = ctx
  const {student,id,proof} = await enroll(ctx,'jess')
  assert.deepEqual((await student.get('/bank/catalog.json')).courses,[])
  const questions = '/bank/questions/alpha/01.json'
  await expect(student.send(questions),404)
  await expect(student.send(statePath,'PUT',preference('dark')),200)
  await expect(owner.change({action:'access',id,courseIds:['alpha']}),200)
  await expect(student.send('/api/state'),401)
  const second = await signed(env,guest.login('Jess',proof))
  assert.deepEqual((await second.get('/bank/catalog.json')).courses.map(c=>c.id),['alpha'])
  await expect(second.send(questions),200)
  await expect(owner.change({action:'access',id,courseIds:[]}),200)
  await expect(second.send(questions),401)
  const third = await signed(env,guest.login('jess',proof))
  await expect(third.send(questions),404)
  await expect(owner.change({action:'status',id,active:false}),200)
  await expect(third.send('/api/state'),401)
  await expect(guest.login('jess',proof),401)
  await expect(owner.change({action:'status',id,active:true}),200)
  await expect(third.send('/api/state'),401)
  const restored = await signed(env,guest.login('jess',proof))
  const reset = await invitation(owner,{action:'invite',id})
  await expect(restored.send('/api/state'),401)
  await expect(guest.login('jess',proof),401)
  const replacement = secrets()
  await signed(env,guest.accept(reset.token,replacement))
  await expect(guest.login('jess',proof),401)
  const after = await signed(env,guest.login('jess',replacement.proof))
  assert.equal((await after.get('/api/state')).records[0].value.theme,'dark')
})

test('identical record IDs stay private to each student, including after a same-browser account switch', async t => {
  const ctx = await setup(t)
  const a = await enroll(ctx,'alice',['alpha'])
  const b = await enroll(ctx,'bruno',['beta'])
  assert.notEqual(a.id,b.id)
  await expect(a.student.send(statePath,'PUT',preference('dark')),200)
  assert.deepEqual((await b.student.get('/api/state')).records,[])
  await expect(b.student.send(statePath,'PUT',preference('light')),200)
  await expect(b.student.send('/api/state','GET',undefined,{'X-Prepdeck-User':a.id}),401)
  await expect(b.student.send(statePath,'PUT',{...preference('dark'),version:1},{'X-Prepdeck-User':a.id}),401)
  await expect(a.student.send('/bank/catalog.json','GET',undefined,{'X-Prepdeck-User':identity.id}),401)
  for (const kind of ['course','test','question','profile','archive','image','revision']) {
    await expect(a.student.send('/api/state/'+kind+'/entry','PUT',{version:0,value:{}}),403)
  }
  await expect(a.student.send('/api/images/'+crypto.randomUUID(),'PUT',{}),403)
  await expect(b.student.send('/bank/solutions/alpha/01.json'),404)
  for (const [account,theme] of [[a,'dark'],[b,'light']]) {
    const state = await account.student.get('/api/state')
    assert.equal(state.records.length,1)
    assert.equal(state.records[0].value.theme,theme)
  }
  assert.deepEqual((await ctx.owner.get('/api/state')).records,[])
})

test('the owner sees recent scores and aggregate accuracy without private answers or preferences', async t => {
  const ctx = await setup(t)
  const {student} = await enroll(ctx,'alice',['alpha'])
  await enroll(ctx,'bruno')
  const now = Date.now()
  for (let i=0; i<12; i++) {
    const created = now - 30000 + 1000*i
    const a = newAttempt({mode:'practice',title:'Session '+i,courseId:'alpha',examCode:'ALPHA',
      testId:'alpha-01',minutes:0,pass:75,questions:[question]},created)
    a.answers[question.id] = [i%2 ? 'A':'B']
    a.updatedAt = a.finishedAt = created+500
    a.score = score([question],a.answers)
    await expect(student.send('/api/state/attempt/'+a.id,'PUT',{version:0,value:a}),200)
  }
  const { students:[alice,bruno] } = await ctx.owner.roster()
  assert.equal(alice.completed,12)
  assert.equal(alice.accuracy,50)
  assert.equal(alice.results.length,10)
  assert.equal(alice.results[0].title,'Session 11')
  assert.equal(alice.results.at(-1).title,'Session 2')
  assert.deepEqual(Object.keys(alice.results[0]).sort(),['correct','finishedAt','mode','title','total'])
  assert.equal(bruno.completed,0)
  assert.deepEqual(bruno.results,[])
  assert.equal(bruno.accuracy,null)
})

test('student sign-in is rate limited independently per username and the counter expires', async t => {
  const ctx = await setup(t)
  const {env,guest} = ctx
  const a = await enroll(ctx,'Alice')
  const b = await enroll(ctx,'bruno')
  assert.deepEqual(await (await guest.salt('alice')).json(),{salt:a.salt})
  const unknown = await (await guest.salt('other')).json()
  assert.match(unknown.salt,/^[\w-]{43}$/)
  assert.deepEqual(await (await guest.salt('other')).json(),unknown)
  const now = Date.now()
  const clock = t.mock.method(Date,'now',()=>now)
  const attempts = await Promise.all(Array.from({length:6},()=>guest.login('ALICE',bytes())))
  assert.deepEqual(attempts.map(r => r.status).sort(),[401,401,401,401,401,429])
  const limited = await expect(guest.login('alice',a.proof),429)
  assert.equal(limited.headers.get('Retry-After'),'300')
  await signed(env,guest.login('bruno',b.proof))
  clock.mock.mockImplementation(()=>now+300001)
  const signedIn = await signed(env,guest.login('alice',a.proof))
  assert.equal((await signedIn.get('/api/session')).user.id,a.id)
})
