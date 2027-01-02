import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { openDatabase } from '../scripts/d1-local.mjs'
import worker from '../src/worker.js'
import { accessPolicy, adminSession, studentSession } from '../src/auth.js'

const origin = 'https://study.example'
const course = { id:'alpha', title:'Course', examCode:'A', instructor:'', pass:70, minutes:30 }
const bankTest = { id:'alpha-01', title:'Test', kind:'practice', questionCount:1, number:1,
  questionsFile:'questions/alpha/01.json', solutionsFile:'solutions/alpha/01.json' }
const question = {
  id:'alpha-01-q01', contentId:'a'.repeat(64), testId:bankTest.id, number:1, domain:'Topic',
  prompt:[{ text:'Choose one.' }], type:'single', key:['A'], selectCount:1, feedback:{},
  options:['A','B'].map(id => ({ id, body:[{ text:id }] })), explanation:[{ text:'The first answer.' }]
}
const catalog = { courses:[{...course, tests:[bankTest]}, {...course, id:'beta', tests:[]}] }
const generated = () => 'user-' + randomUUID()

async function fixture(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const owner = '123', rev = randomUUID(), editorId = 'student-' + randomUUID()
  const env = { DB:db, APP_ORIGIN:origin, GITHUB_OWNER_ID:owner, GITHUB_CLIENT_ID:'fixture',
    GITHUB_CLIENT_SECRET:randomUUID(), SESSION_SECRET:randomBytes(32).toString('hex'),
    ASSETS:{ async fetch(request) {
      const path = new URL(request.url).pathname.slice(6)
      if (path === 'catalog.json') return Response.json(catalog)
      if (path === bankTest.questionsFile) return Response.json({testId:bankTest.id, questions:[question]})
      if (path === bankTest.solutionsFile) return Response.json({testId:bankTest.id,
        solutions:[{questionId:question.id, explanation:question.explanation, key:question.key}]})
      return new Response(null, {status:404})
    } }
  }
  function client(session) {
    const cookie = session.headers.get('Set-Cookie').split(';')[0]
    const send = (path, init={}) => worker.fetch(new Request(origin + path, {...init,
      headers:{ Origin:origin, Cookie:cookie, ...init.headers }}), env)
    const put = (kind, value, version=0, id=value.id) => send('/api/state/' + kind + '/' + id, {
      method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({value,version})
    })
    const records = async () => (await (await send('/api/state')).json()).records
    return {send, put, records}
  }
  await db.prepare('INSERT INTO admin_login(user_id,username,salt,verifier,revision) VALUES(?,?,?,?,?)')
    .bind(owner, 'Owner', 'fixture', 'fixture', rev).run()
  async function member(id, name, role, courses) {
    const revision = randomUUID(), policy = accessPolicy({role})
    await db.prepare(`INSERT INTO students
      (id,owner_id,username,course_ids,salt,verifier,revision,created_at,access_policy)
      VALUES(?,?,?,?,?,?,?,?,?)`)
      .bind(id,owner,name,JSON.stringify(courses),'fixture','fixture',revision,Date.now(),
        policy && JSON.stringify(policy)).run()
    return client(await studentSession(env, origin, id, revision))
  }
  return { db, env, editorId, owner:client(await adminSession(env, origin, null, 'Owner', rev)),
    editor:await member(editorId, 'Editor', 'editor', []),
    user:await member('student-' + randomUUID(), 'Learner', 'user', ['alpha']) }
}

test('editors share teaching material while preserving personal settings, order, and study privacy', async t => {
  const {owner, editor, user} = await fixture(t)
  const state = '/api/state'
  assert.equal((await editor.send('/api/students')).status, 403)
  assert.equal((await user.put('course', course)).status, 403)
  assert.equal((await owner.put('attempt', {id:'private'})).status, 200)
  assert.equal((await owner.put('profile', {ids:['beta']}, 0, 'course-order')).status, 200)
  assert.deepEqual(await editor.records(), [])
  const first = await editor.send(state)
  const headers = { 'If-None-Match':first.headers.get('ETag') }
  assert.equal((await editor.send(state, {headers})).status, 304)
  assert.equal((await owner.put('course', course)).status, 200)
  assert.equal((await editor.send(state, {headers})).status, 200)
  assert.equal((await editor.put('course', {...course,title:'Updated'}, 1)).status, 200)
  assert.equal((await editor.put('course', course, 1)).status, 409)
  assert.equal((await editor.put('profile', {ids:['alpha']}, 0, 'course-order')).status, 200)
  assert.equal((await editor.put('profile', {ids:[]}, 0, 'other')).status, 403)
  assert.equal((await editor.put('settings', {favorite:'beta',theme:'light',size:10}, 0, 'preferences')).status, 200)
  assert.deepEqual((await editor.records()).map(r=>r.kind), ['course','profile','settings'])
  assert.deepEqual((await owner.records()).map(r=>r.kind), ['attempt','course','profile'])
  assert.deepEqual((await owner.records()).find(r=>r.kind==='profile').value.ids, ['beta'])
  assert.deepEqual(await user.records(), [])
  const visible = await (await user.send('/bank/catalog.json')).json()
  assert.deepEqual(visible.courses.map(c=>c.title), ['Updated'])
  assert.equal((await editor.send('/api/versions/course/alpha')).status, 200)
})

test('editors may update real questions and create material only under the correct parent', async t => {
  const {editor, owner, user} = await fixture(t)
  assert.equal((await editor.put('course', {...course,id:'missing'})).status, 400)
  assert.equal((await editor.put('course', {...course,tests:[]})).status, 400)
  assert.equal((await editor.put('question', {...question,contentId:'b'.repeat(64)})).status, 400)
  assert.equal((await editor.put('question', question)).status, 200)
  assert.equal((await editor.put('question', {...question, hidden:true}, 1)).status, 200)
  assert.equal((await editor.put('question', {...question, hidden:false}, 2)).status, 200)
  const newCourse = {...course, id:generated()}
  const newTest = {id:generated(), courseId:newCourse.id, title:'Practice', kind:'practice', questionCount:0}
  const added = {...question, id:generated(), contentId:undefined, added:true, testId:newTest.id}
  assert.equal((await editor.put('test', newTest)).status, 400)
  assert.equal((await editor.put('question', added)).status, 400)
  assert.equal((await editor.put('course', newCourse)).status, 200)
  assert.equal((await editor.put('test', newTest)).status, 200)
  assert.equal((await editor.put('test', {...newTest,courseId:'alpha'}, 1)).status, 400)
  assert.equal((await editor.put('question', added)).status, 200)
  assert.equal((await editor.put('question', {...added,testId:bankTest.id}, 1)).status, 400)
  assert.equal((await owner.records()).length, 4)
  assert.equal((await (await user.send('/bank/catalog.json')).json()).courses.length, 1)
})

test('editor image uploads are shared with the owner and validated when attached', async t => {
  const {editor, owner, user} = await fixture(t)
  const path = '/api/images/' + randomUUID()
  const data = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const image = {method:'PUT',headers:{'Content-Type':'image/gif'},body:data}
  const edit = {...question, prompt:[{text:'Choose one.',images:[path]}]}
  assert.equal((await editor.put('question', edit)).status, 400)
  assert.equal((await user.send(path, image)).status, 403)
  assert.equal((await editor.send(path, image)).status, 201)
  assert.equal((await owner.send(path)).status, 200)
  assert.equal((await editor.put('question', edit)).status, 200)
  assert.equal((await user.send(path)).status, 200)
})

test('a removed editor cannot use a previous session to write', async t => {
  const {db, editorId, editor, owner} = await fixture(t)
  await db.prepare('UPDATE students SET access_policy=NULL,revision=? WHERE id=?').bind(randomUUID(),editorId).run()
  assert.equal((await editor.put('course', course)).status, 401)
  assert.deepEqual(await owner.records(), [])
})

test('a permission change during content validation cancels the write and the conflict response', async t => {
  const {db, env, editorId, editor, owner} = await fixture(t)
  assert.equal((await owner.put('course', course)).status, 200)
  const source = env.ASSETS.fetch
  env.ASSETS = {async fetch(req) {
    await db.prepare('UPDATE students SET access_policy=NULL,revision=? WHERE id=?')
      .bind(randomUUID(),editorId).run()
    return source(req)
  }}
  const result = await editor.put('course', {...course, title:'Pending edit'}, 1)
  assert.equal(result.status, 403)
  assert.equal((await result.json()).record, undefined)
  assert.deepEqual((await owner.records()).map(r=>r.value), [course])
})
