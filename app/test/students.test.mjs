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

test('only the signed-in owner sees a protected first row, even before sending any invites', async t => {
  const { students } = await import('../web/students.js')
  const { store } = await import('../web/data.js')
  const previous = store.session
  t.after(() => { store.session = previous })
  const root = {}, list = []
  t.mock.method(globalThis, 'fetch', async (path,init) => {
    assert.equal(path,rosterPath)
    assert.equal(init.method,undefined)
    return Response.json({ courses, students:list })
  })
  async function render(user) {
    store.session = { user }
    await students(root,{})
    return root.innerHTML.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) || []
  }
  const owner = { ...identity, login:'teacher<team>&' }
  const initial = await render(owner)
  assert.equal(initial.length,1)
  assert.match(initial[0],/class="student-row owner-row"/)
  assert.match(initial[0],/teacher&lt;team&gt;&amp;/)
  assert.match(initial[0],/Owner \(You\)/)
  assert.match(initial[0],/Protected/)
  assert.doesNotMatch(initial[0],/data-index|data-student|<button\b|teacher<team>/)
  assert.doesNotMatch(root.innerHTML,/No users yet/)
  assert.match(root.innerHTML,/User list<\/h2>\s*<span[^>]*>1<\/span>/)
  assert.match(root.innerHTML,/1 active · 0 pending/)

  list.push({id:'learner',username:'learner',active:true,enrolled:true,courseIds:[],results:[]},
    {id:'pending',username:'pending',active:true,enrolled:false,courseIds:[],inviteExpiresAt:Date.now()+60000})
  const rows = await render(owner)
  assert.equal(rows.length,3)
  assert.match(rows[0],/owner-row/)
  assert.match(rows[1],/data-index="0"[\s\S]*learner/)
  assert.match(rows[2],/data-index="1"[\s\S]*pending/)
  assert.match(root.innerHTML,/User list<\/h2>\s*<span[^>]*>3<\/span>/)
  assert.match(root.innerHTML,/2 active · 1 pending/)

  for (const manageUsers of [true,false]) {
    const access = {role:manageUsers?'admin':'user',permissions:{manageUsers,editCourses:manageUsers,viewResults:true}}
    const delegated = await render({id:'staff',login:'staff',role:'student',access})
    assert.equal(delegated.length,2)
    assert.match(root.innerHTML,/User list<\/h2>\s*<span[^>]*>2<\/span>/)
    assert.match(root.innerHTML,/1 active/)
    assert.doesNotMatch(root.innerHTML,/owner-row|Owner \(You\)|Protected|teacher/)
  }
})

test('archived assignments alone cannot enable saving access or trigger a sign-out', async t => {
  const {students} = await import('../web/students.js')
  const { store } = await import('../web/data.js')
  const previous = store.session
  t.after(() => { store.session = previous })
  store.session = { user:identity }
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

test('typing a username and choosing a role leave the course filter and selections untouched', async t => {
  const { students } = await import('../web/students.js')
  const { store } = await import('../web/data.js')
  const previous = store.session
  t.after(() => { store.session = previous })
  store.session = {user:identity}
  t.mock.method(globalThis,'fetch',async () => Response.json({courses,students:[]}))
  let scans = 0
  const labels = courses.map(({id,title}) => ({
    textContent:title,
    querySelector:() => ({value:id, checked:id==='alpha'}),
    set hidden(value) { scans++ },
    get hidden() { return false }
  }))
  const fields = {
    username:{name:'username',value:'learner',setCustomValidity(){}}, only:{checked:false},
    accessRole:{name:'accessRole',value:'user'}, manageUsers:{}, editCourses:{}, viewResults:{}
  }
  const picker = {}, status = {}
  const controls = {
    '[type=search]':{value:''}, '.student-picker':picker, '[role=status]':status,
    '#permission-toggle':{querySelector:()=>({})}
  }
  const form = {elements:fields,querySelectorAll:()=>labels,querySelector:s=>controls[s]||{focus(){}}}
  const dialog = {querySelector:()=>form,addEventListener(){},setAttribute(){}}
  const root = {}
  await students(root,{modal:()=>dialog})
  const create = {dataset:{student:'create'},closest:()=>null}
  await root.onclick({target:{closest:()=>create}})
  assert.equal(status.textContent,'1 of 2 selected')
  const initial = scans
  form.oninput({target:fields.username})
  fields.accessRole.value = 'admin'
  form.oninput({target:fields.accessRole})
  fields.accessRole.onchange()
  assert.ok(picker.hidden && fields.manageUsers.checked && fields.viewResults.checked)
  fields.accessRole.value = 'user'
  fields.accessRole.onchange()
  assert.equal(picker.hidden,false)
  assert.equal(status.textContent,'1 of 2 selected')
  assert.equal(scans,initial)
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

test('the owner can manage invitations from Pages while signed-out requests are denied', async t => {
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
  for (const body of [{action:'access',access:{role:'user'}},{action:'invite'},{action:'status',active:false}]) {
    await expect(teacher.change({...body,id:identity.id}),400)
  }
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

async function enrollAs(ctx, username, access, courseIds=[]) {
  const {token} = await invitation(ctx.owner,{...create(username,courseIds),access})
  const data = secrets()
  const account = await signed(ctx.env,ctx.guest.accept(token,data))
  const {user} = await account.get('/api/session')
  assert.equal(user.role,'student')
  assert.equal(user.access.role,access.role)
  assert.ok(!Object.hasOwn(user,'revision'))
  return {account,id:user.id,access:user.access,...data}
}

test('only the owner can delegate roles, change grants, or reset elevated accounts', async t => {
  const ctx = await setup(t)
  const {owner,env,guest} = ctx
  const regular = await enroll(ctx,'learner',['alpha'])
  const manager = await enrollAs(ctx,'mentor',{role:'admin'})
  const editor = await enrollAs(ctx,'author',{role:'editor'})
  assert.deepEqual(manager.access.permissions,{manageUsers:true,editCourses:true,viewResults:true})
  assert.deepEqual(editor.access.permissions,{manageUsers:false,editCourses:true,viewResults:false})
  await expect(editor.account.send(rosterPath),403)
  await expect(manager.account.send('/api/admin','PUT',{username:'other',...secrets()}),403)
  const list = await manager.account.roster()
  assert.deepEqual(list.students.map(s=>s.id),[regular.id])
  assert.deepEqual(list.courses.map(c=>c.id),['alpha','beta'])
  assert.deepEqual(list.students[0].results,[])
  assert.ok(!JSON.stringify(list).includes(identity.login))
  await expect(manager.account.change({action:'status',id:identity.id,active:false}),400)
  for (const id of [manager.id,editor.id]) {
    for (const body of [{action:'status',active:false},{action:'invite'},{action:'access',courseIds:[]}]) {
      await expect(manager.account.change({id,...body}),403)
    }
  }
  await expect(manager.account.change({...create('staff'),access:{role:'admin'}}),403)
  await expect(manager.account.change({action:'access',id:regular.id,courseIds:[],access:{role:'editor'}}),403)
  await expect(manager.account.change({action:'access',id:regular.id,courseIds:['beta']}),200)
  await expect(regular.student.send('/api/state'),401)
  const user = await signed(env,guest.login('learner',regular.proof))
  assert.deepEqual((await user.get('/api/session')).user.courseIds,['beta'])
  await expect(owner.change({action:'access',id:regular.id,access:{role:'admin'}}),200)
  await expect(user.send('/api/state'),401)
  const promoted = await signed(env,guest.login('learner',regular.proof))
  assert.deepEqual((await promoted.get('/api/session')).user.access,manager.access)
  await expect(promoted.send(rosterPath),200)
  await expect(owner.change({action:'access',id:regular.id,access:{role:'user'}}),200)
  await expect(promoted.send(rosterPath),401)
  const demoted = await signed(env,guest.login('learner',regular.proof))
  await expect(demoted.send(rosterPath),403)
  assert.deepEqual((await demoted.get('/api/session')).user.courseIds,['beta'])
})

test('a manager with limited courses cannot assign, reset or suspend outside their scope, or see scores', async t => {
  const ctx = await setup(t)
  const local = await enroll(ctx,'local',['alpha'])
  const wider = await enroll(ctx,'wider',['alpha','beta'])
  const manager = await enrollAs(ctx,'helper',{role:'user',permissions:{manageUsers:true}},['alpha'])
  const {account} = manager
  const roster = await account.roster()
  assert.deepEqual(roster.courses.map(c=>c.id),['alpha'])
  assert.deepEqual(roster.students.map(s=>s.id),[local.id])
  for (const name of ['accuracy','completed','lastActive','results']) assert.ok(!(name in roster.students[0]))
  await expect(account.change(create('other',['beta'])),403)
  await expect(account.change({id:local.id,action:'access',courseIds:['alpha','beta']}),403)
  for (const body of [{action:'status',active:false},{action:'invite'},{action:'access',courseIds:[]}]) {
    await expect(account.change({id:wider.id,...body}),403)
  }
  await expect(wider.student.send('/api/state'),200)
  await expect(account.change({id:local.id,action:'status',active:false}),200)
  await expect(local.student.send('/api/state'),401)
  await expect(account.change({id:local.id,action:'status',active:true}),200)
  await invitation(account,{action:'invite',id:local.id})
  await invitation(account,create('newbie',['alpha']))
  assert.deepEqual((await account.roster()).students.map(s=>s.username),['local','newbie'])
})

test('results permission alone exposes summaries, not course grants, credentials, or writes', async t => {
  const ctx = await setup(t)
  const regular = await enroll(ctx,'learner',['alpha'])
  const viewer = await enrollAs(ctx,'coach',{role:'user',permissions:{viewResults:true}})
  await enrollAs(ctx,'staff',{role:'editor'})
  const a = newAttempt({mode:'practice',title:'My test',courseId:'alpha',examCode:'ALPHA',
    testId:'alpha-01',minutes:0,pass:75,questions:[question]})
  a.answers[question.id]=['A']
  a.updatedAt=a.finishedAt=Date.now()
  a.score=score([question],a.answers)
  await expect(regular.student.send('/api/state/attempt/'+a.id,'PUT',{version:0,value:a}),200)
  const roster = await viewer.account.roster()
  assert.deepEqual(roster.courses,[])
  assert.deepEqual(roster.students.map(s=>s.id),[regular.id])
  assert.ok(!JSON.stringify(roster).includes(identity.login))
  const row = roster.students[0]
  assert.equal(row.accuracy,100)
  assert.equal(row.results[0].correct,1)
  for (const key of ['inviteExpiresAt','courseIds','delegatedCredential','answers','access']) assert.ok(!(key in row))
  await expect(viewer.account.change({action:'invite',id:regular.id}),403)
  await expect(viewer.account.change(create('extra')),403)
})

test('promotion replaces pending invitations and delegated credentials, preserving account data', async t => {
  const ctx = await setup(t)
  const {env,owner,guest} = ctx
  const {account} = await enrollAs(ctx,'helper',{role:'admin'})
  const pending = await invitation(account,create('pending'))
  const granted = await invitation(account,create('granted',['alpha']))
  const user = await signed(env,guest.accept(granted.token,secrets()))
  await expect(user.send(statePath,'PUT',preference('dark')),200)
  const rows = (await owner.roster()).students.filter(r=>r.delegatedCredential)
  assert.equal(rows.length,2)
  for (const {id} of rows) {
    const next = await invitation(owner,{action:'access',id,access:{role:'editor'}})
    const editor = await signed(env,guest.accept(next.token,secrets()))
    assert.equal((await editor.get('/api/session')).user.access.role,'editor')
    await expect(account.change({action:'invite',id}),403)
  }
  await expect(guest.accept(pending.token,secrets()),410)
  await expect(user.send('/api/state'),401)
  const grantedRow = (await owner.roster()).students.find(r=>r.username==='granted')
  assert.ok(!grantedRow.delegatedCredential)
  const saved = await env.DB.prepare("SELECT payload FROM app_records WHERE user_id=? AND kind='settings'").bind(grantedRow.id).first()
  assert.equal(JSON.parse(saved.payload).theme,'dark')
})

test('invalid policies never change identities, current sign-ins or valid pending links', async t => {
  const ctx = await setup(t)
  const {owner,guest} = ctx
  const regular = await enroll(ctx,'learner',['alpha'])
  for (const access of [null,{},[],{role:'owner'},{role:'user',extra:true},{role:'editor',permissions:null},
    {role:'admin',permissions:{owner:true}},{role:'editor',permissions:{editCourses:1}}]) {
    await expect(owner.change({action:'access',id:regular.id,access}),400)
    await expect(owner.change({...create('bad'),access}),400)
  }
  await expect(regular.student.send('/api/state'),200)
  const pending = await invitation(owner,create('pending'))
  const {id} = (await owner.roster()).students.find(s=>s.username==='pending')
  await expect(owner.change({id,action:'access',courseIds:['beta']}),200)
  await expect(guest.inspect(pending.token),200)
  const replacement = await invitation(owner,{id,action:'access',access:{role:'admin'}})
  await expect(guest.inspect(pending.token),410)
  await expect(guest.inspect(replacement.token),200)
})

test('a concurrent demotion prevents a management write already in progress', async t => {
  const ctx = await setup(t)
  const {owner,env} = ctx
  const {account,id} = await enrollAs(ctx,'mentor',{role:'admin'})
  const original = env.ASSETS.fetch
  let demoted = false
  // Swap the asset binding to force an uncached catalog read after authentication.
  env.ASSETS = { async fetch(req) {
    if (!demoted) {
      demoted = true
      await expect(owner.change({action:'access',id,access:{role:'user'}}),200)
    }
    return original(req)
  } }
  await expect(account.change(create('extra',['alpha'])),409)
  assert.equal(demoted,true)
  assert.deepEqual((await owner.roster()).students.map(s=>s.username),['mentor'])
  await expect(account.send(rosterPath),401)
})
