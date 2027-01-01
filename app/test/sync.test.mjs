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
