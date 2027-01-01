import test from 'node:test'
import assert from 'node:assert/strict'
import {api} from '../src/api.js'
import {openDatabase} from '../scripts/d1-local.mjs'
import {newAttempt} from '../web/engine.js'
const base='http://127.0.0.1:8773'
const owner='local'
function harness(t) {
  const DB=openDatabase(':memory:')
  const storage=new Map()
  const current=new EventTarget()
  const orig=globalThis.fetch
  globalThis.window=current
  const disk={
    get length(){return storage.size},
    key(i){return [...storage.keys()][i]},
    getItem(key){return storage.get(key)??null},
    removeItem(key){storage.delete(key)},
    setItem(key,value){storage.set(key,value)}
  }
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:disk})
  let offline=false
  globalThis.fetch=async(path,init)=>{
    if(offline)throw new Error('offline')
    if(path==='/api/session')return Response.json({user:{id:owner,login:owner},local:true})
    if(path==='/bank/catalog.json')return Response.json({courses:[]})
    return api(new Request(base+path,init),{DB},owner)
  }
  t.after(()=>{DB.close();globalThis.fetch=orig;delete globalThis.window;delete globalThis.localStorage})
  return {current,storage,setOffline:v=>offline=v}
}
function create(){
  return newAttempt({mode:'practice',questions:[{id:'t-1'}],courseId:'c',examCode:'EX',title:'Practice',pass:75,minutes:0})
}
test('a saved draft survives an interrupted connection and a new browser context',async t=>{
  const {storage,setOffline}=harness(t)
  const one=await import('../web/data.js?browser1')
  await one.init()
  const a=create()
  await one.put('attempt',a.id,a)
  setOffline(true)
  a.answers['t-1']=['B']
  await assert.rejects(one.put('attempt',a.id,a),/offline/)
  assert.equal(storage.size,1)
  setOffline(false)
  const two=await import('../web/data.js?browser2')
  await two.init()
  assert.equal(two.waiting(),false)
  assert.equal(storage.size,0)
  const three=await import('../web/data.js?browser3')
  await three.init()
  assert.deepEqual(three.value('attempt',a.id).answers['t-1'],['B'])
})
test('two independent devices editing an attempt preserve both answers without silently overwriting',async t=>{
  const {current}=harness(t)
  const one=await import('../web/data.js?a')
  const two=await import('../web/data.js?b')
  await one.init()
  const a=create()
  await one.put('attempt',a.id,a)
  await two.init()
  await one.put('attempt',a.id,{...a,answers:{'t-1':['B']}})
  let conflict=false
  current.addEventListener('attemptconflict',()=>conflict=true)
  await assert.rejects(two.put('attempt',a.id,{...a,answers:{'t-1':['D']}}),/Another browser/)
  await two.flush()
  const third=await import('../web/data.js?c')
  await third.init()
  assert.equal(conflict,true)
  assert.equal(third.attempts().length,2)
  assert.deepEqual(third.value('attempt',a.id).answers['t-1'],['B'])
  assert.deepEqual(third.attempts().find(x=>x.id!==a.id).answers['t-1'],['D'])
})
test('fast answer changes queue in order and preserve the final choice',async t=>{
  harness(t)
  const client=await import('../web/data.js?fast')
  await client.init()
  const a=create()
  const writes=[]
  for(const letter of 'ABCDAABBABCCBD') {
    a.answers['t-1']=[letter]
    writes.push(client.put('attempt',a.id,a))
    await Promise.resolve()
  }
  await Promise.all(writes);await client.flush()
  const another=await import('../web/data.js?seen')
  await another.init()
  assert.deepEqual(another.attempts()[0].answers['t-1'],['D'])
  assert.equal(another.attempts().length,1)
})


test('an unchanged check transfers no history and the next edit invalidates it',async t=>{
  harness(t)
  const one=await import('../web/data.js?tag1'),two=await import('../web/data.js?tag2')
  await one.init()
  const a=create()
  await one.put('attempt',a.id,a)
  await two.init()
  const original=globalThis.fetch,calls=[]
  globalThis.fetch=async(...args)=>{
    const res=await original(...args)
    if(args[0]==='/api/state')calls.push([res.status,res.body===null])
    return res
  }
  assert.equal(await two.refresh(),false)
  await one.put('attempt',a.id,{...a,answers:{'t-1':['A']}})
  assert.equal(await two.refresh(),true)
  assert.deepEqual(two.attempts()[0].answers['t-1'],['A'])
  assert.equal(await two.refresh(),false)
  assert.deepEqual(calls,[[304,true],[200,false],[304,true]])
})
test('a rejected offline course edit remains available as a draft after reopening',async t=>{
  harness(t)
  const one=await import('../web/data.js?conf1'),two=await import('../web/data.js?conf2')
  await one.init()
  await two.init()
  await one.put('course','xyz',{id:'xyz',title:'First'})
  await assert.rejects(two.put('course','xyz',{id:'xyz',title:'Second'}),/draft/)
  const other=await import('../web/data.js?conf3')
  await other.init()
  assert.equal(other.value('course','xyz').title,'First')
  assert.equal(other.conflictDrafts()[0].value.title,'Second')
  assert.equal(other.waiting(),false)
})

test('a permanently rejected edit cannot block unrelated autosaves or reappear on restart',async t=>{
  harness(t)
  const client=await import('../web/data.js?permanent')
  await client.init()
  await client.put('course','c',{id:'c',title:'Saved'})
  const attempt=create()
  const oversized={id:'c',title:'x'.repeat(1024*1024)}
  const edit=client.put('course','c',oversized)
  const save=client.put('attempt',attempt.id,attempt)
  await assert.rejects(edit,/limit|1 MiB/)
  await save
  assert.equal(client.waiting(),false)
  assert.equal(client.value('course','c').title,'Saved')
  const second=await import('../web/data.js?permanent-reopened')
  await second.init()
  assert.equal(second.waiting(),false)
  assert.equal(second.attempts()[0].id,attempt.id)
  assert.equal(second.conflictDrafts()[0].value.title.length,oversized.title.length)
})

test('a server rejection rolls back to the last acknowledged version, while a transient failure retries',async t=>{
  harness(t)
  const client=await import('../web/data.js?retries')
  await client.init()
  const real=globalThis.fetch, first=Promise.withResolvers(), gate=Promise.withResolvers()
  let status=200
  globalThis.fetch=async(path,init)=>{
    if(status!==200)return Response.json({error:'Save failed'},{status})
    first.resolve()
    await gate.promise
    return real(path,init)
  }
  const edit=title=>client.put('course','c',{id:'c',title})
  const start=edit('First')
  await first.promise
  const second=edit('Second')
  status=400
  gate.resolve()
  await start
  await assert.rejects(second,/Save failed/)
  assert.equal(client.row('course','c').version,1)
  assert.equal(client.value('course','c').title,'First')
  status=503
  await assert.rejects(edit('Third'),/Save failed/)
  assert.equal(client.waiting(),true)
  status=200
  await client.flush()
  assert.equal(client.row('course','c').version,2)
  assert.equal(client.value('course','c').title,'Third')
})

test('a rejection keeps an update from another browser received while the save was pending',async t=>{
  harness(t)
  const one=await import('../web/data.js?overlap1'),two=await import('../web/data.js?overlap2')
  await one.init()
  await two.init()
  await one.put('course','c',{id:'c',title:'Remote'})
  const real=globalThis.fetch, read=Promise.withResolvers(), release=Promise.withResolvers(), reject=Promise.withResolvers()
  globalThis.fetch=async(path,init)=>{
    if(init.method==='PUT'){
      await reject.promise
      return Response.json({error:'Too large'},{status:413})
    }
    read.resolve()
    await release.promise
    return real(path,init)
  }
  const refresh=two.refresh()
  await read.promise
  const save=two.put('course','c',{id:'c',title:'Pending'})
  release.resolve()
  await refresh
  assert.equal(two.value('course','c').title,'Pending')
  reject.resolve()
  await assert.rejects(save,/Too large/)
  assert.equal(two.value('course','c').title,'Remote')
  assert.equal(await two.refresh(),false)
})

const bankTest=i=>({id:'t'+i,questionsFile:'q/'+i+'.json',solutionsFile:'s/'+i+'.json'})
function mockTests(t,barrier){
  const requests=new Map()
  t.mock.method(globalThis,'fetch',async path=>{
    const [,kind,id]=/^\/bank\/([qs])\/(\d+)\.json$/.exec(path)
    requests.set(path,(requests.get(path)||0)+1)
    if(id==='0'&&barrier)await barrier
    return Response.json(kind==='q'?{questions:[{id}]}:{solutions:[{questionId:id,correctOptionIds:['A']}]})
  })
  return requests
}

test('question sources and solved tests evict the least recently used completed downloads',async t=>{
  const {store,questions,courseIndex}=await import('../web/data.js?lru')
  const requests=mockTests(t)
  for(let i=0;i<12;i++)await questions(bankTest(i))
  await questions(bankTest(0))
  await courseIndex({tests:[bankTest(1)]})
  await questions(bankTest(12))
  assert.equal(store.loading.size,12)
  assert.equal(store.tests.size,12)
  assert.ok(store.loading.has('t0')&&!store.loading.has('t1'))
  assert.ok(store.tests.has('q/1.json')&&!store.tests.has('q/0.json'))
  assert.equal((await questions(bankTest(1)))[0].id,'1')
  assert.equal(requests.get('/bank/q/1.json'),1)
  assert.equal(requests.get('/bank/s/1.json'),2)
  await courseIndex({tests:[bankTest(0)]})
  assert.equal(requests.get('/bank/q/0.json'),2)
  assert.equal(requests.get('/bank/s/0.json'),1)
})

test('slow downloads stay shared across cache pressure, then cannot restore private data after logout',async t=>{
  const {store,questions,courseIndex,closeStudy}=await import('../web/data.js?slow')
  const gate=Promise.withResolvers()
  const requests=mockTests(t,gate.promise)
  const first=questions(bankTest(0))
  await Promise.all(Array.from({length:14},(_,i)=>questions(bankTest(i+1))))
  const waiting=[first,questions(bankTest(0)),courseIndex({tests:[bankTest(0)]})]
  assert.equal(requests.get('/bank/q/0.json'),1)
  assert.equal(requests.get('/bank/s/0.json'),1)
  await closeStudy()
  gate.resolve()
  await Promise.all(waiting.map(p=>assert.rejects(p,/session has ended/)))
  assert.equal(store.tests.size+store.loading.size,0)
})

test('catalog counts apply question edits once per test and reflect subsequent changes',async()=>{
  const {store,courses}=await import('../web/data.js?counts')
  store.catalog={courses:[{id:'main',tests:[{...bankTest(1),questionCount:3},{...bankTest(2),questionCount:2,hidden:true}]}]}
  const set=(kind,id,value)=>store.rows.set(kind+'/'+id,{kind,id,value})
  set('test','custom',{id:'custom',courseId:'main',questionCount:42})
  set('question','removed',{testId:'t1',hidden:true})
  set('question','renamed',{testId:'t1'})
  set('question','hidden-new',{testId:'t1',added:true,hidden:true})
  set('question','new',{testId:'t2',added:true})
  set('question','custom-new',{testId:'custom',added:true})
  const counts=archived=>courses(archived)[0].tests.map(t=>t.questionCount)
  assert.deepEqual(counts(false),[2,1])
  assert.deepEqual(counts(true),[2,3,1])
  set('question','removed',null)
  set('question','custom-new',{testId:'custom',added:true,hidden:true})
  assert.deepEqual(counts(true),[3,3,0])
})
