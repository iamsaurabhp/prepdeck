import test from 'node:test'
import assert from 'node:assert/strict'
import {store,value,put,flush,loadAttempt,attempts} from '../web/data.js'
import {newAttempt,score,timingState,validTiming} from '../web/engine.js'
import {leaveQuiz,openAttempt,setup,summary,checkExpired} from '../web/quiz.js'

const record=(kind,item,version=1)=>store.rows.set(kind+'/'+item.id,{kind,id:item.id,value:item,version})
const click=(root,cmd,pick)=>root.onclick({preventDefault(){},target:{closest:selector=>{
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
  store.session={local:true,user:{id:'local',login:'Local learner'}}
  store.catalog={courses:[{id:'c',title:'Course',examCode:'EX',tests:[{id:'t',title:'Test'}]}]}
  const form={elements:{course:{},test:{},topic:{value:''},filter:{value:'all',options:[{value:'all'},{value:'saved'}]},size:{value:10},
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

test('practice remembers the selected size across small and empty pools and counts only the chosen topic',async t=>{
  const {q,root,ui,form}=mapHarness(t)
  record('question',{...q,id:'fourth',domain:'Other'})
  const {topic,filter,size}=form.elements
  await setup(root,ui,'practice',{})
  size.value=3
  size.oninput()
  topic.value='Other'
  topic.onchange()
  assert.equal(size.value,1)
  assert.equal(filter.options[0].textContent,'All questions (1)')
  filter.value='saved'
  filter.onchange()
  assert.equal(size.disabled,true)
  topic.value=''
  filter.value='all'
  filter.onchange()
  assert.equal(size.disabled,false)
  assert.equal(size.value,3)
  assert.equal(filter.options[0].textContent,'All questions (4)')
})

test('quick practice respects the selected default size without altering the source pool',async t=>{
  const {root,ui,routes}=mapHarness(t)
  record('settings',{id:'preferences',size:2})
  await setup(root,ui,'practice',{quick:true})
  const [a]=attempts()
  assert.equal(new Set(a.ids).size,2)
  assert.equal(a.ids.length,2)
  assert.deepEqual(routes,[['quiz',{id:a.id}]])
})

test('a temporary network failure at launch opens the same staged mock instead of leaving a hidden timer',async t=>{
  const {root,ui,form,network,routes,writes}=harness(t)
  await setup(root,ui,'mock',{})
  form.elements.minutes.value=10
  network.offline=true
  await form.onsubmit({preventDefault(){}})
  const [a]=attempts()
  assert.deepEqual(routes,[['quiz',{id:a.id}]])
  assert.equal(a.deadline-a.createdAt,600000)
  network.offline=false
  await flush()
  assert.deepEqual(writes.map(w=>w.id),[a.id])
})

test('Save & exit at the deadline cannot navigate away before the mock is graded',async t=>{
  const {a,root,ui,routes,writes}=harness(t)
  a.mode='mock'
  a.deadline=Date.now()+60000
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  t.mock.method(Date,'now',()=>a.deadline)
  let prevented=false
  await root.onclick({preventDefault(){prevented=true},target:{closest:()=>null}})
  assert.equal(prevented,true)
  assert.deepEqual(routes,[['result',{id:a.id}]])
  assert.equal(writes.length,1)
  assert.equal(writes[0].value.score.skipped,1)
})

test('one finish control remains reachable before and on the last question, and review returns to results',async t=>{
  const {a,root,ui,modal,routes,jump}=mapHarness(t)
  record('attempt',a)
  await openAttempt(root,ui,{id:a.id})
  const finishes=()=>root.innerHTML.match(/data-q="finish"/g)?.length||0
  assert.equal(finishes(),1)
  assert.match(root.innerHTML,/data-q="finish">Finish</)
  await jump(4)
  assert.equal(finishes(),1)
  assert.match(root.innerHTML,/data-q="finish"[^>]*>Submit /)
  const submit=click(root,'finish')
  modal.returnValue='ok'
  modal.close()
  await submit
  assert.equal(routes[0][0],'result')
  await openAttempt(root,ui,{id:a.id,index:3})
  assert.equal(finishes(),0)
  assert.match(root.innerHTML,/data-q="return"[^>]*>Results /)
  await click(root,'return')
  assert.equal(routes[1][0],'result')
})

test('new-session labels match the setup mode and review snippets respect words, whitespace and diagrams',async t=>{
  const {a,questions,ui,routes}=mapHarness(t)
  questions[0].prompt=[{text:'  Look \n at   '},{text:' this diagram. '}]
  questions[1].prompt=[{images:['diagram']},{text:' \n '}]
  questions[2].prompt=[{text:'What happens when '+'x'.repeat(120)}]
  questions[3].prompt=[{text:'😀'.repeat(70)}]
  a.score=score(questions,a.answers)
  a.finishedAt=Date.now()
  const fields={}
  const review={querySelector(s){return fields[s]??={value:'',querySelector:()=>({}),querySelectorAll:()=>[{},{}]}}}
  for(const [mode,label] of [['practice','New practice'],['mock','New mock exam']]){
    record('attempt',{...a,mode})
    await summary(review,ui,{id:a.id})
    assert.ok(review.innerHTML.includes('id="retry">'+label+'</button>'))
    fields['#retry'].onclick()
    assert.equal(routes.at(-1)[0],mode)
  }
  const list=fields['.review-list'].innerHTML
  assert.match(list,/>Look at this diagram\.</)
  assert.match(list,/>Diagram question</)
  assert.match(list,/>What happens when…</)
  assert.ok(list.includes('😀'.repeat(63)+'…'))
})

test('a review round trip restores the filtered list and original question without writing an attempt',async t=>{
  const {a,questions,root,ui,routes,writes}=mapHarness(t)
  a.score=score(questions,a.answers)
  a.finishedAt=Date.now()
  record('attempt',a)
  const fields={}
  const review={querySelector(s){return fields[s]??={value:'',querySelector:()=>({}),querySelectorAll:()=>[{},{}]}}}
  await summary(review,ui,{id:a.id})
  fields['[aria-label="Review filter"]'].value='skipped'
  fields['[aria-label="Review topic"]'].value='0'
  fields['input[type=search]'].value='#3'
  fields['input[type=search]'].oninput()
  const expected=fields['.review-list'].innerHTML
  assert.deepEqual([...expected.matchAll(/data-review="(\d+)"/g)].map(m=>m[1]),['2'])
  review.onclick({target:{closest:()=>({dataset:{review:'2'},classList:{contains:s=>s==='result-answer'}})}})
  await openAttempt(root,ui,routes[0][1])
  assert.match(root.innerHTML,/Question 3 \/ 4/)
  await click(root,'return')
  for(const field of Object.values(fields))field.value=''
  await summary(review,ui,routes[1][1])
  assert.equal(fields['.review-list'].innerHTML,expected)
  assert.equal(fields['[aria-label="Review filter"]'].value,'skipped')
  assert.equal(fields['[aria-label="Review topic"]'].value,'0')
  assert.equal(fields['input[type=search]'].value,'#3')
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

function timedExam(t,overtime=true,canPause=true){
  const h=mapHarness(t),{a}=h
  const start=a.createdAt
  let now=start
  t.mock.method(Date,'now',()=>now)
  let tick
  t.mock.method(globalThis,'setInterval',callback=>{tick=callback;return 1})
  Object.assign(a,{mode:'mock',deadline:start+60000,testId:'t'})
  if(overtime||canPause)a.timing={overtime,canPause,pausedAt:null,pausedMs:0}
  record('attempt',a)
  return {...h,at:seconds=>{now=start+seconds*1000},tick:()=>tick(),saved:()=>value('attempt',a.id)}
}

test('leaving after three answers saves position, hides content during a pause and resumes after the original deadline',async t=>{
  const {root,ui,a,at,saved,tick,writes}=timedExam(t,false)
  await openAttempt(root,ui,{id:a.id})
  for(const option of ['A','B','A']){
    await click(root,null,option)
    await click(root,'next')
  }
  at(23)
  leaveQuiz(true)
  await flush()
  assert.equal(saved().position,3)
  assert.equal(saved().timing.pausedAt,a.createdAt+23000)
  assert.deepEqual(saved().answers,{q:['A'],second:['B'],third:['A']})
  at(3600)
  assert.equal(await checkExpired(),false)
  await openAttempt(root,ui,{id:a.id})
  assert.match(root.innerHTML,/Exam paused/)
  assert.doesNotMatch(root.innerHTML,/data-pick/)
  const count=writes.length
  await click(root,null,'B')
  await tick()
  assert.equal(writes.length,count)
  leaveQuiz()
  await openAttempt(root,ui,{id:a.id,resume:true})
  await flush()
  assert.match(root.innerHTML,/Question 4 \/ 4/)
  assert.equal(timingState(saved()).remaining,37000)
  assert.equal(validTiming(saved()),true)
  at(3636)
  await tick()
  assert.equal(saved().score,null)
  at(3638)
  await tick()
  await flush()
  assert.equal(saved().score.correct,2)
  assert.equal(saved().finishedAt,a.createdAt+3637000)
  assert.equal(validTiming(saved()),true)
})

test('an overtime test waits for consent, keeps earning credit and reports extra time separately from pauses',async t=>{
  const {a,root,ui,modal,at,saved,tick}=timedExam(t)
  await openAttempt(root,ui,{id:a.id})
  at(10)
  await click(root,'pause')
  at(40)
  await click(root,'resume-time')
  await flush()
  at(89)
  await tick()
  assert.equal(timingState(saved()).remaining,1000)
  at(90)
  await tick()
  assert.match(root.innerHTML,/Time is up/)
  assert.match(root.innerHTML,/Submit now/)
  assert.equal(await checkExpired(),false)
  await click(root,null,'A')
  assert.deepEqual(saved().answers,{})
  at(94)
  await click(root,'continue')
  assert.match(root.innerHTML,/\+00:04/)
  await click(root,null,'A')
  await click(root,'pause')
  at(104)
  await click(root,'resume-time')
  at(115)
  const submitting=click(root,'finish')
  modal.returnValue='ok'
  modal.close()
  await submitting
  await flush()
  const result=saved()
  assert.equal(validTiming(result),true)
  assert.equal(result.score.correct,1)
  assert.equal(timingState(result).extra,15000)
  const fields={}
  const review={querySelector(s){return fields[s]??={value:'',querySelector:()=>({}),querySelectorAll:()=>[{},{}]}}}
  await summary(review,ui,{id:a.id})
  assert.match(review.innerHTML,/01:15 active/)
  assert.match(review.innerHTML,/Extra time <b>00:15/)
  assert.match(review.innerHTML,/Paused <b>00:40/)
})

test('strict mock continues away from the screen, overtime-only waits for a decision after reopening',async t=>{
  const {a,root,ui,at,saved}=timedExam(t,false,false)
  await openAttempt(root,ui,{id:a.id})
  assert.doesNotMatch(root.innerHTML,/data-q="pause"/)
  leaveQuiz(true)
  const extra={...a,id:'overtime',timing:{overtime:true,canPause:false,pausedMs:0,pausedAt:null}}
  record('attempt',extra)
  at(120)
  assert.equal(await checkExpired(),true)
  assert.equal(saved().finishedAt,a.deadline)
  assert.equal(value('attempt','overtime').score,null)
  await openAttempt(root,ui,{id:'overtime'})
  assert.match(root.innerHTML,/Continue in extra time/)
  assert.match(root.innerHTML,/\+01:00/)
})

test('switching away pauses once and restores the same saved test from the mock setup',async t=>{
  const {a,root,ui,at,saved,writes}=timedExam(t)
  const events=new EventTarget()
  document.addEventListener=events.addEventListener.bind(events)
  document.removeEventListener=events.removeEventListener.bind(events)
  await openAttempt(root,ui,{id:a.id})
  at(12)
  document.hidden=true
  events.dispatchEvent(new Event('visibilitychange'))
  events.dispatchEvent(new Event('visibilitychange'))
  await flush()
  assert.equal(writes.length,1)
  assert.equal(saved().timing.pausedAt,a.createdAt+12000)
  assert.match(root.innerHTML,/Exam paused/)
  leaveQuiz()
  document.hidden=false
  await setup(root,ui,'mock',{})
  assert.ok(root.innerHTML.includes('data-action="resume" data-id="'+a.id+'"'))
})

test('a reused resume route never unpauses a later remote pause',async t=>{
  const {root,ui,a,saved,at,writes}=timedExam(t)
  const route={id:a.id,resume:true}
  await openAttempt(root,ui,route)
  leaveQuiz()
  at(10)
  record('attempt',{...a,timing:{...a.timing,pausedAt:a.createdAt+5000},updatedAt:a.createdAt+5000},2)
  await openAttempt(root,ui,route)
  await flush()
  assert.match(root.innerHTML,/Exam paused/)
  assert.equal(timingState(saved()).paused,true)
  assert.equal(writes.length,0)
})
