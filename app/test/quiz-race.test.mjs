import test from 'node:test'
import assert from 'node:assert/strict'
import {store,value,put,flush,loadAttempt,attempts} from '../web/data.js'
import {newAttempt,score} from '../web/engine.js'
import {leaveQuiz,openAttempt,setup} from '../web/quiz.js'

const record=(kind,item,version=1)=>store.rows.set(kind+'/'+item.id,{kind,id:item.id,value:item,version})
const click=(root,cmd,pick)=>root.onclick({target:{closest:selector=>{
  if(selector==='button')return {dataset:{q:cmd}}
  if(selector==='.choice')return {querySelector:()=>({dataset:{pick}})}
}}})

// Exercise real staging, acknowledgements and rendering with a small DOM stub.
function harness(t){
  const writes=[],routes=[],network={offline:false}
  const toast={classList:{add(){},remove(){}}}
  const modal=new EventTarget()
  modal.showModal=()=>{modal.open=true}
  modal.close=()=>{modal.open=false;modal.dispatchEvent(new Event('close'))}
  globalThis.document={querySelector:s=>s==='#toast'?toast:modal}
  globalThis.window={scrollTo(){}}
  t.mock.method(globalThis,'setTimeout',()=>0)
  t.mock.method(globalThis,'fetch',async (path,init)=>{
    if(network.offline)throw new Error('offline')
    if(path==='/api/versions/question/q')return Response.json({records:[{version:1,value:q}]})
    const [, , ,kind,id]=path.split('/')
    const {value,version}=JSON.parse(init.body)
    const record={kind,id,value,version:version+1}
    writes.push(record)
    return Response.json({record})
  })
  store.session={local:true}
  store.catalog={courses:[{id:'c',title:'Course',examCode:'EX',tests:[{id:'t',title:'Test'}]}]}
  const form={elements:{course:{},test:{},topic:{value:''},filter:{value:'all'},size:{value:10},
    randomize:{checked:false},minutes:{value:0},pass:{value:75}},querySelector:()=>({})}
  const root={querySelector:s=>s==='form'?form:null,querySelectorAll:()=>[]}
  const ui={go(page,opts){routes.push([page,opts]);leaveQuiz()}}
  const q={id:'q',added:true,testId:'t',domain:'Topic',prompt:[{text:'Question'}],
    options:['A','B'].map(id=>({id,body:[{text:id}]})),key:['A'],explanation:[]}
  const a=newAttempt({mode:'practice',courseId:'c',examCode:'EX',title:'Test',pass:75,
    questions:[{...q,version:1}]})
  record('question',q)
  t.after(async()=>{
    leaveQuiz()
    network.offline=false
    await flush()
    store.rows.clear()
    delete globalThis.window
    delete globalThis.document
  })
  return {a,q,root,ui,routes,network,toast,modal,writes,form}
}

function mapHarness(t){
  const h=harness(t),{a,q,root}=h
  const questions=[q,...['second','third','fourth'].map(id=>({...q,id}))]
  for(const item of questions.slice(1)){
    record('question',item)
    a.ids.push(item.id)
    a.revisions[item.id]=1
  }
  const press=dataset=>{
    const button={dataset,closest:s=>s==='[data-map]'?root:null}
    return root.onclick({target:{closest:s=>s==='button'?button:null}})
  }
  const numbers=()=>Array.from(root.innerHTML.matchAll(/data-num="(\d+)"/g),m=>Number(m[1])+1)
  const filter=async (mapFilter,expected)=>{
    await press({mapFilter})
    assert.match(root.innerHTML,new RegExp(`data-map-filter="${mapFilter}"[^>]*aria-pressed="true"[^>]*>[^<]*<span>${expected.length}</span>`))
    assert.deepEqual(numbers(),expected)
  }
  return {...h,questions,filter,numbers,jump:n=>press({num:String(n-1)})}
}

test('question filters distinguish skipped and unseen questions and preserve overlapping flags after resume',async t=>{
  const {a,root,ui,writes,filter,jump,numbers}=mapHarness(t)
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  await click(root,null,'A')
  await click(root,'next')
  await click(root,'flag')
  await jump(4)
  await click(root,null,'B')
  await click(root,'flag')
  await flush()
  assert.deepEqual(value('attempt',a.id).answers,{q:['A'],second:[],fourth:['B']})
  leaveQuiz()
  await openAttempt(root,ui,{id:a.id})
  const saved=writes.length
  await filter('flagged',[2,4])
  await filter('unanswered',[2,3])
  await filter('all',[1,2,3,4])
  await filter('skipped',[2])
  await flush()
  assert.equal(writes.length,saved)
  await jump(2)
  await click(root,null,'A')
  assert.deepEqual(numbers(),[])
  assert.deepEqual(value('attempt',a.id).answers.second,['A'])
  await filter('flagged',[2,4])
  await filter('unanswered',[3])
})

test('a mock skips only questions left blank until submission, then includes every blank in review',async t=>{
  const {a,questions,root,ui,writes,filter,jump}=mapHarness(t)
  a.mode='mock'
  a.answers={q:['A']}
  a.flagged=['q','fourth']
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  await jump(3)
  await flush()
  const afterJump=writes.length
  await jump(3)
  await flush()
  assert.equal(writes.length,afterJump)
  assert.deepEqual(value('attempt',a.id).answers,{q:['A']})
  await click(root,'next')
  await filter('skipped',[3])
  await flush()
  const saved=writes.length,{value:latest,version}=writes.at(-1)
  leaveQuiz()
  record('attempt',{...latest,score:score(questions,latest.answers),finishedAt:Date.now()},version+1)
  await openAttempt(root,ui,{id:a.id})
  await filter('skipped',[2,3,4])
  await filter('flagged',[1,4])
  await jump(1)
  assert.match(root.innerHTML,/Question 1 \/ 4/)
  await jump(4)
  assert.match(root.innerHTML,/Question 4 \/ 4/)
  await flush()
  assert.equal(writes.length,saved)
})

test('a refresh during load cannot re-grade an expired session already submitted elsewhere',async t=>{
  const {a,q,root,ui,writes}=harness(t)
  a.deadline=Date.now()-1000
  record('attempt',a)
  const opening=openAttempt(root,ui,{id:a.id})
  const answers={q:['A']}
  record('attempt',{...a,answers,score:score([q],answers)},2)
  await opening
  assert.match(root.innerHTML,/Your answer · A/)
  assert.doesNotMatch(root.innerHTML,/data-q="finish"/)
  assert.equal(writes.length,0)
})

test('an answer click cannot overwrite a newer session between sync and rerender',async t=>{
  const {a,root,ui,routes,writes}=harness(t)
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  record('attempt',{...a,answers:{q:['B']}},2)
  await click(root,null,'A')
  assert.deepEqual(value('attempt',a.id).answers,{q:['B']})
  assert.deepEqual(routes,[['quiz',{id:a.id}]])
  assert.equal(writes.length,0)
})

test('submit checks again after the confirmation dialog closes',async t=>{
  const {a,root,ui,modal,writes,routes}=harness(t)
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  const submit=click(root,'finish')
  assert.equal(modal.open,true)
  record('attempt',{...a,answers:{q:['B']}},2)
  modal.returnValue='ok'
  modal.close()
  await submit
  assert.equal(value('attempt',a.id).score,null)
  assert.equal(routes[0][0],'quiz')
  assert.equal(writes.length,0)
})

test('rapid changes and offline retries tolerate replacement by the saved copy',async t=>{
  const {a,root,ui,network,routes}=harness(t)
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  network.offline=true
  await Promise.all([click(root,null,'A'),click(root,null,'B'),click(root,'flag')])
  assert.deepEqual(value('attempt',a.id).answers,{q:['B']})
  network.offline=false
  await flush()
  await click(root,null,'A')
  await flush()
  assert.deepEqual(value('attempt',a.id).answers,{q:['A']})
  assert.deepEqual(value('attempt',a.id).flagged,['q'])
  assert.deepEqual(routes,[])
})

test('a new unsynced question blocks only until its first committed revision exists',async t=>{
  const {q,root,ui,network,toast}=harness(t)
  store.rows.clear()
  network.offline=true
  await assert.rejects(put('question',q.id,q),/offline/)
  await setup(root,ui,'practice',{quick:true})
  assert.match(toast.textContent,/Sync the edited questions/)
  assert.equal(attempts().length,0)
  network.offline=false
  await setup(root,ui,'practice',{quick:true})
  assert.deepEqual(attempts()[0].revisions,{q:1})
  assert.deepEqual(await loadAttempt(attempts()[0]),[q])
})

test('a mock pins the revision committed while its builder was open',async t=>{
  const {q,root,ui,network,form}=harness(t)
  network.offline=true
  await assert.rejects(put('question',q.id,{...q,key:['B']}),/offline/)
  await setup(root,ui,'mock',{})
  network.offline=false
  await flush()
  form.onsubmit({preventDefault(){}})
  await flush()
  assert.deepEqual(attempts()[0].revisions,{q:2})
  assert.deepEqual((await loadAttempt(attempts()[0]))[0].key,['B'])
})

test('an edit awaiting acknowledgement cannot change a previous review',async t=>{
  const {a,q,root,ui,network}=harness(t)
  a.answers.q=['A']
  a.score=score([q],a.answers)
  record('attempt',a)
  network.offline=true
  await assert.rejects(put('question',q.id,{...q,key:['B']}),/offline/)
  network.offline=false
  await openAttempt(root,ui,{id:a.id})
  assert.match(root.innerHTML,/Answer · A/)
  assert.doesNotMatch(root.innerHTML,/Answer · B/)
})

test('leaving during a pending launch prevents a late attempt or redirect',async t=>{
  const {q,root,ui,network,form,routes}=harness(t)
  network.offline=true
  await assert.rejects(put('question',q.id,{...q,key:['B']}),/offline/)
  await setup(root,ui,'mock',{})
  network.offline=false
  form.onsubmit({preventDefault(){}})
  leaveQuiz()
  await flush()
  assert.equal(attempts().length,0)
  assert.deepEqual(routes,[])
})

test('review keeps option IDs and answer text out of HTML markup',async t=>{
  const {a,q,root,ui}=harness(t)
  q.options[0].id='"><img src=x>'
  a.answers.q=['<script>']
  a.score=score([q],a.answers)
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  assert.doesNotMatch(root.innerHTML,/<img src=x>|<script>/)
  assert.match(root.innerHTML,/data-pick="&quot;&gt;&lt;img src=x&gt;"/)
  assert.match(root.innerHTML,/Your answer · &lt;script&gt;/)
})
