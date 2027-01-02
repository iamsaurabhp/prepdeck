import test from 'node:test'
import assert from 'node:assert/strict'
import { openDatabase } from '../scripts/d1-local.mjs'
import { availableCourses, studentBank, studentShared } from '../src/sharing.js'
import { api } from '../src/api.js'

const origin = 'https://study.example'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const owner = '123'
const learner = { role: 'student', id: 'student:reader', courseIds: ['blue'] }
const student = (...courseIds) => ({ ...learner, courseIds })
const picture = 'images/' + 'b'.repeat(64) + '.png'
const solo = 'images/' + 'c'.repeat(64) + '.png'
const uploaded = '/api/images/eb04eec2-af57-44c9-a24e-c34f5ce48662'
const secret = '/api/images/d28ddbf4-e029-466c-9c83-9df78af59484'
const catalog = { schemaVersion:1, counts:{courses:2,tests:2,images:2}, courses:['blue','red'].map(id => ({
  id, title:id, examCode:id.toUpperCase(), instructor:'Coach', private:'do not copy',
  tests:[{ id:id+'-1', questionCount:2, title:'Basics', number:1, kind:'practice',
    questionsFile:'questions/'+id+'/01.json', solutionsFile:'solutions/'+id+'/01.json' }]
})) }
const index = { [picture]: [['b1','blue-1'],['r1','red-1']], [solo]:[['r2','red-1']] }
const authored = (id, testId, images = []) => ({
  id, testId, added:true, number:1, domain:'Demo', selectCount:1, type:'single', private:'internal',
  prompt:[{text:'Prompt', images, private:'internal'}], options:['A','B'].map(id => ({ id, body:[{ text:id }] })),
  key:['A'], explanation:[{text:'Explanation'}], feedback:{B:[{text:'Try again'}]}
})

function setup(t) {
  const db = openDatabase(':memory:')
  t.after(() => db.close())
  const env = { GITHUB_OWNER_ID:owner, DB:db, ASSETS:{ async fetch(request) {
    assert.equal(request.headers.has('Cookie'), false)
    assert.equal(request.headers.has('Authorization'), false)
    assert.equal(request.redirect, 'manual')
    const path = new URL(request.url).pathname
    if (path === '/bank/catalog.json') return Response.json(catalog)
    if (path === '/bank/access/bb.json' || path === '/bank/access/cc.json') return Response.json(index)
    throw new Error('Unexpected internal fetch '+path)
  } } }
  const served = []
  const asset = async (_, request, url) => {
    served.push(url.pathname)
    if (request.method === 'HEAD') return new Response(null)
    if (url.pathname.startsWith('/bank/images/')) return new Response(png)
    const ids = url.pathname.includes('/blue/') ? ['b1','b2'] : ['r1','r2']
    return url.pathname.startsWith('/bank/questions/') ? Response.json({ questions:ids.map(id => ({id})) })
      : Response.json({ solutions:ids.map(questionId => ({questionId})) })
  }
  const get = (path, profile = learner, method = 'GET') => {
    const url = new URL(path, origin)
    const request = new Request(url, { method, headers:{ Origin:'https://reader.example', Authorization:'Bearer demo' } })
    return url.pathname.startsWith('/bank/') ? studentBank(request,env,url,profile,asset)
      : studentShared(request,env,url,profile,() => api(new Request(origin + url.pathname),env,owner))
  }
  const put = async (kind,id,value,version=0,user=owner) => {
    const res = await api(new Request(origin+'/api/state/'+kind+'/'+id, {
      method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({version,value})
    }),env,user)
    assert.equal(res.status,200)
  }
  const upload = async path => assert.equal((await api(new Request(origin+path, {
    method:'PUT', headers:{'Content-Type':'image/png'}, body:png
  }),env,owner)).status,201)
  return { env, get, put, upload, served }
}

test('only assigned catalog entries and their exact test files are visible', async t => {
  const { get, put, served } = setup(t)
  const cat = '/bank/catalog.json'
  for (const actor of [student(), student('missing'), {...learner,role:'owner'}, null]) {
    assert.deepEqual((await (await get(cat,actor)).json()).courses, [])
    assert.equal((await get('/bank/questions/blue/01.json',actor)).status,404)
  }
  await put('course','blue',{id:'blue',title:'New blue',pass:80,minutes:120,private:'do not copy'})
  await put('test','blue-1',{id:'blue-1',courseId:'blue',title:'Edited',questionsFile:'questions/red/01.json'})
  await put('bookmark','bookmark',{title:'Private bookmark'})
  await put('attempt','attempt',{title:'Private attempt'})
  const data = await (await get(cat)).json()
  assert.deepEqual(data.counts,{courses:1,tests:1})
  assert.equal(data.courses[0].title,'New blue')
  assert.equal(data.courses[0].pass,80)
  assert.equal(data.courses[0].tests[0].title,'Edited')
  assert.equal(data.courses[0].tests[0].questionsFile,'questions/blue/01.json')
  assert.doesNotMatch(JSON.stringify(data),/\bred\b|Private |do not copy/)
  assert.equal(await (await get(cat,learner,'HEAD')).text(),'')
  for (const path of ['/bank/questions/red/01.json','/bank/solutions/red/01.json',
    '/bank/questions/blue/09.json','/bank/access/bb.json','/bank/questions/%62lue/01.json']) {
    for (const method of ['GET','HEAD']) assert.equal((await get(path,learner,method)).status,404)
  }
  assert.deepEqual(served,[])
  for (const kind of ['questions','solutions']) assert.equal((await get('/bank/'+kind+'/blue/01.json')).status,200)
  assert.equal((await get(cat,learner,'PUT')).status,403)
})

test('diagrams require at least one live question in a granted course, even for HEAD', async t => {
  const { get, put, served } = setup(t)
  const both = '/bank/'+picture, red = '/bank/'+solo
  assert.equal((await get(red)).status,404)
  assert.equal((await get(red,learner,'HEAD')).status,404)
  assert.equal((await get(both,student())).status,404)
  assert.deepEqual(served,[])
  assert.equal((await get(both)).status,200)
  assert.equal((await get(both,student('red'))).status,200)
  await put('question','b1',{id:'b1',testId:'blue-1',hidden:true})
  assert.equal((await get(both)).status,404)
  assert.equal((await get(both,student('red'))).status,200)
  assert.deepEqual((await (await get('/bank/questions/blue/01.json')).json()).questions,[{id:'b2'}])
  assert.deepEqual((await (await get('/bank/solutions/blue/01.json')).json()).solutions,[{questionId:'b2'}])
  const data = await (await get('/bank/catalog.json')).json()
  assert.equal(data.courses[0].tests[0].questionCount,1)
  assert.equal(data.sharedRecords.length,0)
  await put('test','red-1',{id:'red-1',courseId:'red',hidden:true})
  assert.equal((await get(red,student('red'))).status,404)
  assert.equal((await get('/bank/solutions/red/01.json',student('red'))).status,404)
  await put('course','blue',{id:'blue',hidden:true})
  assert.equal((await get('/bank/questions/blue/01.json')).status,404)
  assert.equal((await (await get('/bank/catalog.json')).json()).courses.length,0)
})

test('owner-created content and uploads stay scoped to the selected visible courses', async t => {
  const { get, put, env, upload } = setup(t)
  await put('course','mine',{id:'mine',title:'Created',examCode:'MY',private:'do not copy'})
  await put('test','unit',{id:'unit',courseId:'mine',title:'Unit',solutionsFile:'solutions/red/01.json'})
  await put('question','custom',authored('custom','unit',[uploaded]))
  await put('question','q-red',authored('q-red','red-1',[secret]))
  await put('question','fake',authored('fake','unit',[secret]),0,learner.id)
  await upload(uploaded)
  await upload(secret)
  const friend = student('mine')
  const options = await availableCourses(env,origin)
  assert.deepEqual(options.at(-1),{id:'mine',title:'Created',examCode:'MY',instructor:''})
  const data = await (await get('/bank/catalog.json',friend)).json()
  assert.deepEqual(data.courses[0].tests,[{id:'unit',title:'Unit',kind:'practice',questionCount:0}])
  assert.equal(data.sharedRecords.length,1)
  assert.equal(data.sharedRecords[0].value.testId,'unit')
  assert.equal(data.sharedRecords[0].value.options[1].body[0].text,'B')
  assert.deepEqual(data.sharedRecords[0].value.key,['A'])
  assert.doesNotMatch(JSON.stringify(data),/do not copy|internal|fake|q-red/)
  assert.equal((await get(secret,friend)).status,404)
  assert.equal((await get(uploaded)).status,404)
  assert.equal((await get(uploaded,friend,'PUT')).status,403)
  const res = await get(uploaded,friend)
  assert.equal(res.status,200)
  assert.equal(res.headers.get('Content-Type'),'image/png')
  assert.deepEqual(Buffer.from(await res.arrayBuffer()),png)
  await put('course','mine',{id:'mine',title:'Created',hidden:true},1)
  assert.equal((await get(uploaded,friend)).status,404)
  assert.equal((await get('/api/versions/question/custom',friend)).status,404)
  assert.ok(!(await availableCourses(env,origin)).some(c=>c.id==='mine'))
})

test('review fetches only granted revisions from the requesting student’s history', async t => {
  const { get, put, upload } = setup(t)
  const path = '/api/versions/question/custom'
  await upload(uploaded)
  await put('question','custom',authored('custom','blue-1',[uploaded]))
  await put('question','custom',authored('custom','red-1',[secret]),1)
  await put('question','custom',authored('custom','blue-1'),2)
  await put('attempt','mock',{courseId:'blue',ids:['custom'],revisions:{custom:1}},0,'student:other')
  const versions = async () => (await (await get(path)).json()).records.map(r=>r.version)
  assert.deepEqual(await versions(),[3])
  assert.equal((await get(uploaded)).status,404)
  await put('attempt','unrelated',{courseId:'blue',ids:['other'],revisions:{custom:1}},0,learner.id)
  await put('attempt','wrong-course',{courseId:'red',ids:['custom'],revisions:{custom:1}},0,learner.id)
  await put('attempt','wrong-test',{courseId:'blue',testId:'red-1',ids:['custom'],revisions:{custom:1}},0,learner.id)
  assert.deepEqual(await versions(),[3])
  await put('attempt','mock',{courseId:'blue',ids:['custom'],revisions:{custom:1}},0,learner.id)
  await put('attempt','forged',{courseId:'blue',ids:['custom'],revisions:{custom:2}},0,learner.id)
  assert.deepEqual(await versions(),[3,1])
  assert.equal((await get(uploaded)).status,200)
  for (const bad of ['/api/versions/course/blue','/api/versions/test/blue-1','/api/versions/question/missing']) {
    assert.equal((await get(bad)).status,404)
  }
  assert.equal((await get(path,learner,'PUT')).status,403)
  assert.equal((await get(path,student('red'))).status,404)
  await put('question','custom',{...authored('custom','blue-1'),hidden:true},3)
  assert.equal((await get(path)).status,404)
  assert.equal((await get(uploaded)).status,404)
})
