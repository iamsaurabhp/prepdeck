import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../scripts/d1-local.mjs'
import { api } from '../src/api.js'
import { newAttempt, score } from '../web/engine.js'

const origin = 'https://study.example'
const first = { id:'one', domain:'Basics', key:['A'], testId:'t1' }
const second = { id:'two', domain:'Basics', key:['A','C'], testId:'t2' }
const third = { id:'three', domain:'Topics', key:['B'], testId:'t2' }
const options = ['A','B','C'].map(id => ({ id }))
const edited = { ...first, domain:'Changed', key:['B'], version:1, options }
const index = Object.fromEntries([first, second, third].map(q =>
  [q.id, [q.testId, q.domain, q.key, options.map(o => o.id)]]))

function setup(t) {
  const DB = openDatabase(':memory:')
  t.after(() => DB.close())
  const requests = []
  const env = { DB, GITHUB_OWNER_ID:'teacher', ASSETS:{ async fetch(req) {
    const path = new URL(req.url).pathname
    requests.push(path)
    assert.equal(req.headers.has('Cookie'), false)
    assert.equal(req.headers.has('Authorization'), false)
    if (path === '/bank/catalog.json') return Response.json({ courses:[{
      id:'course', tests:['t1','t2'].map((id,i) => ({ id, questionCount:i+1,
        questionsFile:'questions/course/0'+(i+1)+'.json', solutionsFile:'solutions/course/0'+(i+1)+'.json' }))
    }] })
    if (path === '/bank/grading/course.json') return Response.json({ courseId:'course', questions:index })
    throw new Error('Unexpected request')
  } } }
  const learner = { id:'student', role:'student', courseIds:['course'] }
  const put = (kind, value, version, user) => api(new Request(origin + '/api/state/' + kind + '/' + value.id,
    { method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ value, version }) }),
    env, user?.id ?? 'teacher', user)
  const edit = async (q, version=0, kind='question') => assert.equal((await put(kind,q,version)).status,200)
  const save = (a, version=0) => put('attempt',a,version,learner)
  return { learner, save, edit, requests }
}

function attempt(questions=[first], extra={}) {
  return { ...newAttempt({ mode:'mock', courseId:'course', title:'Full session', examCode:'ABC',
    minutes:30, pass:75, questions, ...extra },1000), updatedAt:1000 }
}

function finish(a, qs=[first], answers={one:['A']}) {
  return { ...a, answers, updatedAt:2000, finishedAt:2000, score:score(qs,answers) }
}

test('mixed exams are graded from one private index with exact multi-select, skipped and incorrect answers', async t => {
  const { save, requests } = setup(t)
  const qs = [first,second,third]
  const a = finish(attempt(qs), qs, {one:['B'],two:['C','A']})
  const response = await save(a)
  assert.equal(response.status,200)
  const { record } = await response.json()
  assert.deepEqual(record.value.score,a.score)
  assert.deepEqual([a.score.correct,a.score.wrong,a.score.skipped],[1,1,1])
  assert.deepEqual(requests,['/bank/catalog.json','/bank/grading/course.json'])
  assert.equal((await save({...a,score:null,finishedAt:null},1)).status,400)
})

test('server checks totals, individual outcomes and topic scores independently', async t => {
  const { save } = setup(t)
  const a = finish(attempt())
  const invalid = [
    { ...a.score, correct:0, wrong:1 },
    { ...a.score, outcomes:{ one:'wrong' } },
    { ...a.score, byTopic:{ Basics:{ correct:0,total:1 } } }
  ]
  for (const score of invalid) assert.equal((await save({ ...a,score })).status,400)
  assert.equal((await save({ ...a, answers:{ one:['B'] } })).status,400)
  assert.equal((await save(a)).status,200)
})

test('requests must match assigned tests, IDs and allowed answer choices', async t => {
  const { save, learner } = setup(t)
  const a = attempt()
  for (const patch of [
    {ids:['other']}, {ids:['one','one']}, {testId:'t2'}, {testId:'missing'},
    {answers:{one:['Z']}}, {answers:{one:['A','A']}}, {answers:{two:['A']}},
    {checked:['two']}, {flagged:['unknown']}, {revisions:{unrelated:1}},
    {revisions:{one:1}}, {revisions:{one:0}}
  ]) assert.equal((await save({...a,...patch})).status,400)
  learner.courseIds = []
  assert.equal((await save(a)).status,403)
})

test('autosaves use no bank reads and immutable session fields preserve the original key', async t => {
  const { save, edit, requests } = setup(t)
  const a = attempt([first], { testId:'t1' })
  assert.equal((await save(a)).status,200)
  requests.length = 0
  assert.equal((await save({ ...a, answers:{one:['A']} },1)).status,200)
  for (const change of [{ids:['two']}, {deadline:null}, {revisions:{one:1}}, {testId:null}]) {
    assert.equal((await save({...a,...change},2)).status,400)
  }
  assert.deepEqual(requests,[])
  await edit(edited)
  assert.equal((await save(finish(a),1)).status,409)
  assert.equal((await save(finish(a),2)).status,200)
  assert.equal((await save(attempt())).status,400)
})

test('student timing stays fixed across overnight pauses, offline saves and overtime submission', async t => {
  const { save, requests } = setup(t)
  const timing = { canPause:true, overtime:true, pausedAt:null, pausedMs:0 }
  const a = { ...attempt(), timing }
  assert.equal((await save(a)).status,200)
  requests.length = 0
  for (const next of [undefined, { ...timing, canPause:false }, { ...timing, overtime:false }]) {
    assert.equal((await save({ ...a,timing:next },1)).status,400)
  }
  const paused = { ...a, updatedAt:2000, timing:{ ...timing, pausedAt:2000 } }
  assert.equal((await save(paused,1)).status,200)
  const night = 12 * 3600000
  const resumed = { ...a, updatedAt:2000+night, timing:{ ...timing, pausedMs:night } }
  assert.equal((await save(resumed,2)).status,200)
  assert.equal((await save({ ...resumed,timing },3)).status,400)
  // A single write may contain both the pause and the resume after going offline.
  const offline = { ...resumed, updatedAt:5000+night, timing:{ ...timing, pausedMs:night+2000 } }
  assert.equal((await save(offline,3)).status,200)
  assert.deepEqual(requests,[])
  const finishedAt = a.deadline + offline.timing.pausedMs + 5*60000
  const submitted = { ...finish(offline), finishedAt, updatedAt:finishedAt }
  const response = await save(submitted,4)
  assert.equal(response.status,200)
  const { record } = await response.json()
  assert.equal(record.value.finishedAt,finishedAt)
  assert.equal(record.value.deadline,a.deadline)
  assert.deepEqual(record.value.timing,offline.timing)
  assert.equal(record.value.score.correct,1)
})

test('a legacy strict exam cannot gain overtime or pause permission after starting', async t => {
  const { save } = setup(t)
  const a = attempt()
  assert.equal((await save(a)).status,200)
  const timing = { canPause:true, overtime:true, pausedAt:null, pausedMs:0 }
  assert.equal((await save({ ...a,timing },1)).status,400)
  assert.equal((await save(finish(a),1)).status,200)
})

test('pinned edits survive a new key, but new attempts cannot claim old or hidden versions', async t => {
  const { edit, save } = setup(t)
  await edit(edited)
  const a = attempt([edited])
  assert.equal((await save(a)).status,200)
  const revised = { ...edited, key:['C'], version:2 }
  await edit(revised,1)
  assert.equal((await save(finish(a,[revised],{one:['B']}),1)).status,400)
  assert.equal((await save(finish(a,[edited],{one:['B']}),1)).status,200)
  assert.equal((await save(attempt([edited]))).status,400)
  assert.equal((await save(attempt([revised]))).status,200)
  await edit({ ...revised,hidden:true },2)
  assert.equal((await save(attempt([revised]))).status,400)
  assert.equal((await save(attempt())).status,400)
})

test('custom courses use owner-authored keys without requiring a static asset', async t => {
  const { edit, save, learner, requests } = setup(t)
  learner.courseIds.push('custom')
  await edit({ id:'custom', title:'Added' },0,'course')
  await edit({ id:'new', courseId:'custom', title:'Added' },0,'test')
  const q = { ...edited, id:'authored', testId:'new', added:true }
  await edit(q)
  const a = attempt([q],{courseId:'custom',testId:'new'})
  assert.equal((await save(finish(a,[q],{authored:['B']}))).status,200)
  assert.deepEqual(requests,['/bank/catalog.json'])
  await edit({ id:'new', courseId:'custom', hidden:true },1,'test')
  assert.equal((await save(attempt([q],{courseId:'custom'}))).status,400)
})
