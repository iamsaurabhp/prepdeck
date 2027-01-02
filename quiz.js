import {icon,e,toast,confirm,modal,close,courseOptions,clock,date,busyButton} from './ui.js'
import {store,courses,questions,coursePool,attempts,row,value,put,flush,loadAttempt,imageSource} from './data.js'
import {score,pct,grade,shuffle,newAttempt,reviewMap,timingState,pauseAttempt,resumeAttempt} from './engine.js'

let ticker, generation=0, clearFocus, clearLayout, suspendActive
export function leaveQuiz(leaving=false){
  if(leaving)suspendActive?.(false)
  suspendActive=undefined
  clearFocus?.()
  clearLayout?.()
  clearLayout=undefined
  clearInterval(ticker)
  generation++
}
const primary='primary', label=(id,t)=>`<span class="pill ${e(id)}">${e(t)}</span>`
const countAnswered=a=>Object.values(a.answers).filter(x=>x.length).length
export function practiceSize(){
  const size=Number(value('settings','preferences')?.size)
  return Number.isInteger(size)&&size>=1&&size<=500?size:10
}
function save(a) {
  a.updatedAt=Math.max(Date.now(),(a.updatedAt||0)+1)
  return put('attempt',a.id,a)
}
function finishAttempt(a,qs){
  const end=a.deadline&&!a.timing?.overtime?a.deadline+(a.timing?.pausedMs||0):Infinity
  a.finishedAt=Math.min(Date.now(),end)
  a.score=score(qs,a.answers)
  return save(a)
}
let checking=false
export async function checkExpired(except) {
  if(checking)return false
  checking=true
  let changed=false
  try{
    for(const a of attempts())if(a.id!==except&&!a.score&&a.deadline&&timingState(a).expired){
      if(store.session?.user?.role==='student'&&!store.session.user.access?.permissions?.editCourses&&!store.catalog.courses.some(c=>c.id===a.courseId))continue
      try{
        const qs=await loadAttempt(a)
        if(value('attempt',a.id)!==a)continue
        await finishAttempt(structuredClone(a),qs)
        changed=true
      }catch(err){toast('An expired exam could not sync. '+err.message)}
    }
  }finally{checking=false}
  return changed
}
export async function setup(root,ui,mode,opts) {
  const gen=generation
  const cs=courses(),pref=value('settings','preferences')||{}
  const course=cs.find(c=>c.id===(opts.courseId||pref.favorite))||cs[0]
  const learner=store.session?.user?.role==='student'&&!store.session.user.access?.permissions?.editCourses
  if(!course&&learner){root.innerHTML='<div class="panel empty"><h2>No assigned courses yet</h2><p>Ask your administrator to assign a course, then sign in again.</p></div>';return}
  if(!course){root.innerHTML='<div class="panel empty">Add a course in Course manager before starting.</div>';return}
  const mock=mode==='mock',tests=course.tests.filter(t=>t.questionCount)
  const active=tests.find(t=>t.id===opts.testId)||tests[0]
  const custom=mock&&opts.testId==='mix'
  const standard=mock&&!custom
  const pool=standard?(active?await questions(active):[]):await coursePool(course)
  if(gen!==generation)return
  const sessions=attempts().filter(a=>a.courseId===course.id)
  const review=reviewMap(sessions)
  const ongoing=sessions.find(a=>a.mode===mode&&!a.score&&!timingState(a).expired&&
    (!mock||(a.testId??null)===(standard?active?.id:null)))
  const settings=opts.timer||{}
  const minutes=settings.minutes??course.minutes??90
  const filterTypes={
    all:['All questions',()=>true],
    missed:['Incorrect answers',q=>review.get(q.id)?.outcome==='wrong'],
    due:['Due for review',q=>review.get(q.id)?.due<=Date.now()],
    new:['Unanswered',q=>!review.has(q.id)],
    saved:['Bookmarks',q=>!!value('bookmark',q.id)]
  }
  let busy=false
  async function launch(qs,minutes,pass,timing) {
    if(busy||!qs.length||gen!==generation)return
    busy=true
    try{
      // A draft carries the previous revision (zero for a new question).
      // Resolve only the selected questions, at launch rather than at setup.
      if(qs.some(q=>row('question',q.id)?.operation)){
        try{await flush()}catch(err){throw new Error('Sync the edited questions before starting. '+err.message)}
        if(gen!==generation)return
      }
      const selected=qs.map(q=>{
        const r=row('question',q.id)
        if(!r?.value&&!q.added&&!q.version&&!r?.operation)return q
        if(r?.operation||!r?.version||!r.value||r.value.hidden||r.value.testId!==q.testId){
          throw new Error('Questions changed. Sync and reopen this test before starting.')
        }
        return {...r.value,version:r.version}
      })
      const a=newAttempt({mode,courseId:course.id,examCode:course.examCode,testId:standard?active.id:null,
        title:standard?active.title:custom?course.examCode+' · Custom mock ('+qs.length+')':course.examCode+' · '+qs.length+' practice question'+(qs.length===1?'':'s'),
        minutes,pass,timing,questions:selected})
      try{await save(a)}catch(err){
        // put() has already staged this exact attempt. Starting another timed
        // session on retry would leave this one running unseen in History.
        if(gen!==generation)return
        if((err.status&&err.status<500)||!row('attempt',a.id)?.operation)throw err
        toast('Session started on this device. Keep this tab open while saving retries.')
      }
      if(gen===generation)await ui.go('quiz',{id:a.id})
    }catch(err){if(gen===generation)toast(err.message);busy=false}
  }
  if(opts.quick&&pool.length){
    await launch(shuffle(pool).slice(0,practiceSize()),0,course.pass??75)
    if(gen!==generation)return
  }
  const domains=[...new Set(pool.map(q=>q.domain))].sort()
  const chosen=opts.filter||'all'
  const emptyCourse=learner?'This course has no questions yet. Choose another course or ask your administrator.':'No questions available. Create questions in Course manager.'
  const poolFields=standard?'':`<label class="field">Topic<select name="topic"><option value="">All topics</option>${domains.map(d=>`<option value="${e(d)}">${e(d)}</option>`).join('')}</select></label>
    <div class="grid2 pool-fields"><label class="field">Question pool<select name="filter">${Object.entries(filterTypes).map(([id,[title]])=>`<option value="${e(id)}" ${chosen===id?'selected':''}>${title}</option>`).join('')}</select></label>
    <label class="field">Questions<input name="size" type="number" inputmode="numeric" required min="1" value="${e(pref.size||10)}"></label></div>`
  root.innerHTML=`<div class="builder"><form class="panel stack">
    <div class="segmented"><button type="button" class="${!mock?'active':''}" aria-pressed="${!mock}" data-mode="practice">${icon('target')} Practice</button><button type="button" class="${mock?'active':''}" aria-pressed="${mock}" data-mode="mock">${icon('mock')} Mock exam</button></div>
    <label class="field">Course<select name="course">${courseOptions(cs,course.id)}</select></label>
    ${!pool.length?`<p>${emptyCourse}</p>`:mock?`
    <label class="field">Test<select name="test">${tests.map(t=>`<option value="${e(t.id)}" ${!custom&&t.id===active.id?'selected':''}>${e(t.title)} · ${e(t.questionCount)} questions</option>`).join('')}<option value="mix" ${custom?'selected':''}>Custom mock · mix questions across tests</option></select></label>
    ${custom?poolFields:''}
    <div class="grid2"><label class="field">Time limit (min)<input name="minutes" type="number" inputmode="numeric" required min="0" max="1440" value="${e(minutes)}"><small>0 for untimed</small></label>
    <label class="field">Target score (%)<input name="pass" type="number" inputmode="numeric" min="1" max="100" required value="${e(course.pass??75)}"><small>Personal goal</small></label></div>
    <section class="timing-options" aria-label="Timing options" ${minutes>0?'':'hidden'}>
      <label class="field">When time runs out<select name="overtime">
        <option value="strict">Submit automatically</option>
        <option value="extra" ${settings.overtime?'selected':''}>Ask to continue in extra time</option>
      </select></label>
      <label class="checkbox"><input type="checkbox" name="canPause" ${settings.canPause===false?'':'checked'}> Allow pauses</label>
      <small id="timing-note"></small>
    </section>`:poolFields}
    ${ongoing?`<div class="resume-match"><div><strong>${timingState(ongoing).paused?'Paused':'In progress'} · Question ${ongoing.position+1}</strong>
      <small>${countAnswered(ongoing)} of ${ongoing.ids.length} answered · ${e(date(ongoing.updatedAt,true))}</small></div>
      <button type="button" class="btn" data-action="resume" data-id="${e(ongoing.id)}">Resume</button></div>`:''}
    ${pool.length?`<label class="checkbox"><input type="checkbox" name="randomize" ${standard?'':'checked'}> Shuffle questions</label>
    <div class="toolbar setup-launch"><small id="available" role="status"></small><button type="submit" class="btn primary">${mock?'Start mock exam':'Start practice'} ${icon('arrow')}</button></div>`:''}
  </form>
  <aside class="panel guide stack"><span class="stat-icon">${icon(mock?'clock':'spark')}</span><h2>${mock?'Exam mode':'Practice at your pace'}</h2>
  ${mock?'<p>Answers and explanations are revealed after submission. Select every correct choice for full credit.</p><p>Extra time counts up until you submit. Results separate active time, breaks and extra time.</p>':'<p>Check answers as you go, read the explanations and bookmark questions to revisit.</p><p>Missed questions are due for review after one day. Correct answers extend the interval.</p>'}
  <small>${store.session.local?'Progress saves to this computer.':'Progress syncs with your account.'}</small></aside></div>`
  const f=root.querySelector('form'),el=f.elements
  root.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{
    if(b.dataset.mode!==mode)ui.go(b.dataset.mode,{courseId:course.id})
  })
  el.course.onchange=()=>ui.go(mode,{courseId:el.course.value})
  if(!pool.length)return
  const start=f.querySelector('[type=submit]')
  let requested=practiceSize()
  const byTopic=()=>standard||!el.topic.value?pool:pool.filter(q=>q.domain===el.topic.value)
  const available=(group=byTopic())=>standard?group:group.filter(filterTypes[el.filter.value][1])
  function update(){
    const group=byTopic(),count=available(group).length
    if(!standard){
      for(const option of el.filter.options){
        const [title,match]=filterTypes[option.value]
        option.textContent=title+' ('+group.filter(match).length+')'
      }
      el.size.disabled=!count
      el.size.max=Math.min(count||500,500)
      el.size.value=Math.min(requested,Number(el.size.max))
    }
    start.disabled=busy||!count
    f.querySelector('#available').textContent=count?count+(count===1?' question':' questions')+' available':'No matching questions. Change the filters.'
  }
  function timerSettings(){
    return {minutes:Number(el.minutes.value),overtime:el.overtime?.value==='extra',canPause:!!el.canPause?.checked}
  }
  if(mock){
    const updateTiming=()=>{
      const {minutes,overtime,canPause}=timerSettings()
      f.querySelector('.timing-options').hidden=!(minutes>0)
      f.querySelector('#timing-note').textContent=(canPause?
        'Pause anytime. Leaving the exam also pauses it.':'The clock keeps running even if you leave.')+
        (overtime?' At zero, submit or keep answering.':'')
    }
    el.minutes.oninput=updateTiming
    if(el.canPause)el.canPause.onchange=el.overtime.onchange=updateTiming
    updateTiming()
    el.test.onchange=()=>ui.go(mode,{courseId:course.id,testId:el.test.value,timer:timerSettings()})
  }
  if(!mock&&opts.topic&&domains.includes(opts.topic))el.topic.value=opts.topic
  if(!standard){
    el.topic.onchange=el.filter.onchange=update
    // Remember the learner's chosen size separately from a temporary topic cap.
    el.size.oninput=()=>{
      const n=Number(el.size.value)
      if(Number.isInteger(n)&&n>0&&n<=500)requested=n
    }
  }
  update()
  f.onsubmit=async ev=>{
    ev.preventDefault()
    if(busy||start.disabled||gen!==generation)return
    const group=available()
    const sorted=el.randomize.checked?shuffle(group):group
    const restore=busyButton(start,mock?'Starting exam…':'Starting practice…')
    try{
      await launch(standard?sorted:sorted.slice(0,Number(el.size.value)),mock?Number(el.minutes.value):0,mock?Number(el.pass.value):(course.pass??75),mock?timerSettings():undefined)
    }finally{
      restore()
      if(gen===generation)update()
    }
  }
}
function blocks(list=[]) {
  return list.map(b=>{
    const tag=b.code?'pre':'p'
    return (b.text?`<${tag}>${e(b.text)}</${tag}>`:'')+(b.images||[]).map(path=>`<button type="button" class="diagram" title="Enlarge diagram" data-diagram="${e(path)}"><img loading="lazy" ${imageSource(path)} alt="Study diagram">${icon('expand')}</button>`).join('')
  }).join('')
}
function shortPrompt(q){
  const text=q.prompt.map(b=>b.text).join(' ').replace(/\s+/g,' ').trim()
  if(!text)return 'Diagram question'
  if(text.length<=128)return text
  const boundary=text.lastIndexOf(' ',127)
  // Long identifiers can lack a word boundary. Keep surrogate pairs intact.
  const prefix=boundary>0?text.slice(0,boundary):text.slice(0,127).replace(/[\uD800-\uDBFF]$/,'')
  return prefix+'…'
}
function explanation(q,compact) {
  const main=blocks(q.explanation)
  const notes=Object.entries(q.feedback||{}).filter(([,body])=>body?.length)
    .map(([key,body])=>`<div class="option-notes"><b>Option ${e(key)}</b>${blocks(body)}</div>`).join('')
  if(!compact||!main||!notes)return main+notes
  return main+`<details class="answer-detail"><summary>Why each option is right or wrong</summary>${notes}</details>`
}
export async function openAttempt(root,ui,opts) {
  const gen=generation
  let source=value('attempt',opts.id)
  const a=structuredClone(source)
  if(!a||a.id!==opts.id)throw new Error('This session is unavailable.')
  const qs=await loadAttempt(a)
  if(gen!==generation)return
  if(value('attempt',a.id)!==source)return openAttempt(root,ui,opts)
  if(timingState(a).expired){
    await finishAttempt(a,qs)
    if(gen===generation)return ui.go('result',{id:a.id})
    return
  }
  const readOnly=!!a.score
  // Match the breakpoint at which the desktop navigator would stack below the quiz.
  const compact=window.matchMedia?.('(max-width: 1020px)')
  let i=opts.bookmarkId?Math.max(0,a.ids.indexOf(opts.bookmarkId)):opts.index??a.position
  let submitting=false,focused=false,mapFilter='all',continued=false,gate=''
  const timed=!!a.deadline&&!readOnly
  const canPause=timed&&a.timing?.canPause
  const isExtra=state=>a.timing?.overtime&&state.remaining===0
  const timerLabel=state=>isExtra(state)?'+'+clock(state.extra):clock(state.remaining)
  const timerHTML=(id,state)=>`<span class="pill time${isExtra(state)?' overtime':''}" title="${isExtra(state)?'Extra time':'Time remaining'}">${icon('clock')} <b id="${id}" role="timer">${timerLabel(state)}</b></span>`
  const gateFor=state=>!timed?'':state.paused?'pause':isExtra(state)&&!continued?'limit':''
  const isChecked=q=>readOnly||a.checked.includes(q.id)
  // Focus mode belongs to this view. It never changes a session or its deadline.
  function exitOnEscape(ev){
    if(submitting||gate||ev.key!=='Escape'||ev.defaultPrevented||ev.repeat||document.querySelector('dialog[open]'))return
    ev.preventDefault()
    toggleFocus()
  }
  function toggleFocus(){
    if(focused)clearFocus()
    else{
      focused=true
      document.body.classList.add('quiz-focus')
      document.addEventListener('keydown',exitOnEscape)
      clearFocus=()=>{
        focused=false
        document.body.classList.remove('quiz-focus')
        document.removeEventListener('keydown',exitOnEscape)
        clearFocus=undefined
      }
    }
    render()
    window.scrollTo(0,0)
    root.querySelector('[data-q="focus"]')?.focus({preventScroll:true})
  }
  function current(){
    if(gen!==generation)return false
    const latest=value('attempt',a.id)
    if(latest===source)return true
    // Acknowledging our own staged write replaces the object, not its contents.
    if(JSON.stringify(latest)===JSON.stringify(source)){source=latest;return true}
    close()
    if(latest)ui.go('quiz',{id:a.id})
    else ui.go('history')
    toast('This session changed in another browser. Loaded the latest saved copy.')
    return false
  }
  function persist(){
    save(a).catch(err=>toast(err.message))
    // put() stages synchronously, so rapid clicks never wait for the network.
    source=value('attempt',a.id)
  }
  // Pause replaces the question and any open diagram or navigator.
  // Only transitions need a durable write. Timer ticks never write.
  function suspend(show=true){
    if(!canPause||submitting||gen!==generation||a.timing.pausedAt!=null)return
    const latest=value('attempt',a.id)
    if(latest!==source&&JSON.stringify(latest)!==JSON.stringify(source))return
    if(!pauseAttempt(a))return
    persist()
    if(show)showGate()
  }
  function showGate(){
    root.querySelector('.focus-map[open]')?.close()
    if(document.querySelector('#modal')?.open)close()
    render()
    window.scrollTo(0,0)
    root.querySelector('.exam-break h2')?.focus({preventScroll:true})
  }
  function resume(){
    if(!resumeAttempt(a))return
    persist()
    render()
    window.scrollTo(0,0)
    root.querySelector('.exam-break h2,.question-position')?.focus({preventScroll:true})
  }
  function breakView(state){
    const paused=state.paused
    return `<section class="panel stack exam-break" aria-labelledby="break-title">
      <small>${e(a.examCode)} · Question ${i+1} of ${qs.length}</small>
      <h2 id="break-title" tabindex="-1">${paused?'Exam paused':'Time is up'}</h2>
      <div class="break-clock">${timerHTML('timer',state)}<span>${isExtra(state)?'Extra time':'Time left'}</span></div>
      <p>${countAnswered(a)} of ${qs.length} answered. ${paused?'The clock is stopped. You can close the app and resume later.':'Your answers are saved. Extra time is counting up and will appear in your results.'}</p>
      <div class="actions">${paused?`<button type="button" class="btn primary" data-q="resume-time">${icon('play')} Resume exam</button>
      <button type="button" class="btn" data-action="home">Save &amp; exit</button>`:`<button type="button" class="btn primary" data-q="continue">Continue in extra time</button>
      <button type="button" class="btn" data-q="finish">Submit now</button>`}</div>
    </section>`
  }
  function move(id){
    if(!Number.isInteger(id)||id<0||id>=qs.length||id===i)return
    // Missing means unseen. An empty selection records a visited blank in
    // the same autosave as the move, including jumps in either direction.
    if(!readOnly&&!Object.hasOwn(a.answers,qs[i].id))a.answers[qs[i].id]=[]
    i=id
    if(!readOnly){a.position=i;persist()}
    render();window.scrollTo(0,0)
    root.querySelector('.question-position')?.focus({preventScroll:true})
  }
  function questionGrid(){
    const flags=new Set(a.flagged),checked=new Set(a.checked)
    const counts={all:qs.length,skipped:0,flagged:0,unanswered:0}
    const labels={all:'All',skipped:'Skipped',flagged:'Flagged'}
    if(!readOnly)labels.unanswered='Unanswered'
    const buttons=[]
    for(const [k,q] of qs.entries()){
      const picks=a.answers[q.id],flagged=flags.has(q.id)
      const unanswered=!picks?.length,skipped=unanswered&&(readOnly||Object.hasOwn(a.answers,q.id))
      if(flagged)counts.flagged++
      if(skipped)counts.skipped++
      if(unanswered)counts.unanswered++
      if(mapFilter==='flagged'&&!flagged||mapFilter==='skipped'&&!skipped||mapFilter==='unanswered'&&!unanswered)continue
      const state=readOnly||checked.has(q.id)?grade(q,picks):skipped?'skipped':unanswered?'unanswered':'answered'
      buttons.push(`<button type="button" data-num="${k}" title="Question ${k+1}" aria-label="Question ${k+1}, ${state}${flagged?', flagged':''}" ${i===k?'aria-current="step"':''} class="${i===k?'here ':''}${state} ${flagged?'flagged':''}">${k+1}</button>`)
    }
    const filters=Object.entries(labels).map(([id,name])=>
      `<button type="button" data-map-filter="${id}" aria-pressed="${id===mapFilter}">${name} <span>${counts[id]}</span></button>`).join('')
    const empty=mapFilter==='unanswered'?'All questions answered.':mapFilter==='skipped'?'No skipped questions.':'No flagged questions.'
    return `<div class="map-filters" role="group" aria-label="Filter questions">${filters}</div>
      ${buttons.length?`<div class="qnums">${buttons.join('')}</div>`:`<p class="map-empty" role="status">${empty}</p>`}`
  }
  function navigation(inDialog,answered,progress){
    return `<div class="toolbar"><h3 id="question-map">Questions</h3><div class="actions">
        <small>${answered} / ${qs.length}${inDialog?' answered':''}</small>
        ${inDialog?'<button type="button" class="btn small" data-q="close-map">Close</button>':''}</div></div>
       <div class="bar"><i style="width:${progress}%"></i></div>
       <div data-map>${questionGrid()}</div>
       ${inDialog&&timed?timerHTML('map-timer',timingState(a)):''}`
  }
  function revealCurrent(){
    // The panel is independently scrollable. Never move the learner away
    // from a long answer or explanation when updating the desktop grid.
    const button=root.querySelector('.navigator .qnums [aria-current]')
    if(!button)return
    const grid=button.parentElement,box=grid.getBoundingClientRect(),item=button.getBoundingClientRect()
    if(item.bottom>box.bottom-3||item.top<box.top+3)grid.scrollTop+=item.top-box.top-(box.height-item.height)/2
  }
  function render(){
    const state=timingState(a)
    gate=gateFor(state)
    if(gate){root.innerHTML=breakView(state);return}
    const q=qs[i], selected=a.answers[q.id]||[],checked=isChecked(q),status=grade(q,selected)
    const marked=a.flagged.includes(q.id),saved=!!value('bookmark',q.id)
    const last=i===qs.length-1
    const picked=k=>selected.includes(k)
    const answered=countAnswered(a),progress=pct(answered,qs.length)
    const useMap=focused||compact?.matches
    const position=`Question ${e(i+1)} / ${qs.length}`
    const back=readOnly?'Results':'Save & exit'
    const actions=`<div class="toolbar quiz-actions"><button type="button" data-q="prev" class="btn" ${i===0?'disabled':''}>${icon('back')} Previous</button><div class="actions">
       ${!checked&&a.mode==='practice'?`<button type="button" data-q="check" class="btn primary" ${selected.length===q.key.length?'':'disabled'}>Check answer</button>`:''}
       <button type="button" data-q="${last?(readOnly?'return':'finish'):'next'}" class="btn ${checked||a.mode==='mock'?'primary':''}">${last?(readOnly?'Results':'Submit'):!checked&&!selected.length&&a.mode==='practice'?'Skip':'Next'} ${icon('arrow')}</button></div></div>`
    root.innerHTML=`<div class="toolbar quiz-head"><div class="row"><button type="button" class="btn ghost small" ${readOnly?'data-q="return"':'data-action="home"'} title="${back}">${icon('back')}<span>${back}</span></button><b>${e(a.examCode)} · ${readOnly?'Review':a.mode==='mock'?'Mock exam':'Practice'}</b></div>
      <div class="actions">${timed?timerHTML('timer',state):''}
      ${canPause?`<button type="button" class="btn small" data-q="pause" title="Pause exam" aria-label="Pause exam">${icon('pause')}<span>Pause</span></button>`:''}
      <button type="button" class="btn small" data-q="focus" aria-label="${focused?'Exit focus':'Focus mode'}" ${focused?'aria-keyshortcuts="Escape" title="Exit focus mode (Esc)"':''}>${focused?icon('close')+' Exit focus <kbd aria-hidden="true">Esc</kbd>':icon('expand')+' Focus mode'}</button>
      ${readOnly||last?'':'<button type="button" class="btn small" data-q="finish">Finish</button>'}</div>
      ${useMap?`<div class="bar" role="progressbar" aria-label="Questions answered" aria-valuenow="${answered}" aria-valuemax="${qs.length}"><i style="width:${progress}%"></i></div>`:''}</div>
      <div class="quiz-grid"><div class="panel stack quiz-main">
       <div class="toolbar"><div class="row">${useMap?
         `<button type="button" class="pill question-position" data-q="jump" aria-haspopup="dialog" title="Jump to a question">${position}<span class="sr-only">, jump to a question</span>${icon('chevron')}</button>`:
         `<span tabindex="-1" class="pill question-position">${position}</span>`}</div>
       <div class="actions">${readOnly?'':`<button type="button" class="iconBtn ${marked?'selected':''}" data-q="flag" aria-label="Flag for review" title="Flag for this session" aria-pressed="${marked}">${icon('flag')}</button>`}
       <button type="button" class="iconBtn ${saved?'selected':''}" data-q="bookmark" aria-label="Bookmark question" title="Bookmark question" aria-pressed="${saved}">${icon('bookmark')}</button></div></div>
       <div class="prompt"><small>${e(q.domain)}</small>${blocks(q.prompt)}</div>
       <div class="stack choices"><small>${q.key.length===1?'Select one answer':'Select '+e(q.key.length)+' answers'}${checked?'':' · '+e(selected.length)+' selected'}</small>
       ${q.options.map(o=>{
        const k=o.id,good=checked&&q.key.includes(k),bad=checked&&picked(k)&&!good
        return `<div class="choice ${good?'right':bad?'wrong':picked(k)?'picked':''}"><button type="button" class="pick" data-pick="${e(k)}" aria-pressed="${picked(k)}" ${checked?'disabled':''}><span>${e(k)}</span><span class="sr-only">Option ${e(k)}: ${e(o.body.map(b=>b.text).join(' ').slice(0,70))}</span></button><div class="choice-body">${blocks(o.body)}</div><div class="mark">${good?icon('check'):bad?icon('close'):picked(k)?icon('check'):''}</div></div>`
       }).join('')}</div>
       ${compact?.matches?'':actions}
       ${checked?`<article class="feedback stack" tabindex="-1"><div class="row">${label(status,status==='correct'?'Correct':status==='wrong'?'Incorrect':'Skipped')}<b>Answer · ${e(q.key.join(', '))}</b></div><small>Your answer · ${e(selected.join(', ')||'None')}</small>
       <h3>Explanation</h3><div class="explanation">${explanation(q,compact?.matches)}</div></article>`:''}
       ${compact?.matches?actions:''}
      </div>${useMap?'<dialog class="focus-map" aria-labelledby="question-map"></dialog>':
        `<aside class="panel navigator stack">${navigation(false,answered,progress)}</aside>`}</div>`
    if(!useMap&&i>0)window.requestAnimationFrame?.(revealCurrent)
  }
  async function finish(auto=false) {
    if(submitting||readOnly||a.timing?.pausedAt!=null)return
    if(!auto&&!await confirm('Finish this session?',countAnswered(a)+' of '+qs.length+' questions answered. Your score and review will be saved.','Submit answers'))return
    if(submitting||!current()||a.timing?.pausedAt!=null)return
    if(timingState(a).expired)auto=true
    submitting=true;clearInterval(ticker)
    root.querySelector('.focus-map[open]')?.close()
    if(auto){close();toast('Time is up. Your saved answers were graded.')}
    const restore=Array.from(root.querySelectorAll('[data-q="finish"]'),button=>busyButton(button,'Saving…'))
    try {await finishAttempt(a,qs)}catch(err){toast(err.message)}
    finally{for(const done of restore)done()}
    if(gen===generation)await ui.go('result',{id:a.id})
  }
  root.onclick=async ev=>{
    // Save & exit is delegated to the page. Don't allow that handler to
    // leave before an expired attempt has been graded or after a conflict.
    if(submitting||!current()){ev.preventDefault();return}
    const state=timingState(a)
    if(state.expired){
      ev.preventDefault()
      return finish(true)
    }
    const cmd=ev.target.closest('button')?.dataset.q
    if(gateFor(state)!==gate){
      ev.preventDefault()
      showGate()
      return
    }
    if(gate==='pause'){
      if(cmd==='resume-time')resume()
      return
    }
    if(gate==='limit'){
      if(cmd==='finish')return finish()
      if(cmd==='continue'){
        continued=true
        render()
        root.querySelector('.question-position')?.focus({preventScroll:true})
      }
      return
    }
    if(cmd==='pause')return suspend()
    const img=ev.target.closest('[data-diagram]')
    if(img) {
      const dialog=modal(`<div class="stack"><div class="toolbar"><b>Diagram</b><button type="button" class="btn small">Close</button></div><img class="zoomed" ${imageSource(img.dataset.diagram)} alt="Enlarged study diagram"></div>`)
      dialog.querySelector('button').onclick=close;return
    }
    const q=qs[i],b=ev.target.closest('button')
    if(cmd==='focus')return toggleFocus()
    if(cmd==='jump'){
      const map=root.querySelector('.focus-map')
      // Build the potentially long grid only when the learner opens it.
      const answered=countAnswered(a)
      map.innerHTML=`<div class="stack">${navigation(true,answered,pct(answered,qs.length))}</div>`
      map.showModal()
      ;(map.querySelector('[aria-current]')||map.querySelector('[data-map-filter][aria-pressed="true"]')).focus()
      return
    }
    if(cmd==='close-map')return b.closest('dialog').close()
    if(b?.dataset.mapFilter){
      const map=b.closest('[data-map]')
      mapFilter=b.dataset.mapFilter
      map.innerHTML=questionGrid()
      if(mapFilter==='all')revealCurrent()
      map.querySelector('[data-map-filter][aria-pressed="true"]')?.focus({preventScroll:true})
      return
    }
    if(b?.dataset.num!==undefined){
      b.closest('dialog')?.close()
      return move(Number(b.dataset.num))
    }
    if(cmd==='next'||cmd==='prev')return move(i+(cmd==='next'?1:-1))
    if(cmd==='finish')return finish()
    if(cmd==='return')return ui.go('result',{id:a.id,reviewState:opts.reviewState})
    if(cmd==='bookmark') {
      try{await put('bookmark',q.id,value('bookmark',q.id)?null:{attemptId:a.id,courseId:a.courseId,examCode:a.examCode,title:shortPrompt(q),domain:q.domain})
        if(submitting||!current())return
        // A delayed save must not dismiss the question map or steal keyboard focus.
        if(qs[i]===q){
          const button=root.querySelector('[data-q="bookmark"]'),saved=!!value('bookmark',q.id)
          button?.classList.toggle('selected',saved)
          button?.setAttribute('aria-pressed',String(saved))
        }
        ui.updateBadges?.()
      }catch(err){toast(err.message)}
      return
    }
    if(readOnly)return
    if(cmd==='flag'){
      a.flagged=a.flagged.includes(q.id)?a.flagged.filter(x=>x!==q.id):a.flagged.concat(q.id)
    }else if(isChecked(q))return
    else if(cmd==='check'){
      if(a.answers[q.id]?.length!==q.key.length)return
      a.checked.push(q.id)
    }else{
      const pick=ev.target.closest('.choice')?.querySelector('.pick')?.dataset.pick
      if(!pick)return
      let selected=a.answers[q.id]||[]
      if(selected.includes(pick))selected=selected.filter(x=>x!==pick)
      else if(q.key.length===1)selected=[pick]
      else if(selected.length<q.key.length)selected=[...selected,pick].sort()
      else return toast('Deselect a choice before selecting another.')
      a.answers[q.id]=selected
    }
    const refocus=document.activeElement===b
    a.position=i;persist();render()
    if(refocus&&cmd==='flag')root.querySelector('[data-q="flag"]')?.focus({preventScroll:true})
    if(refocus&&b?.dataset.pick)root.querySelectorAll('[data-pick]')[q.options.findIndex(o=>o.id===b.dataset.pick)]?.focus({preventScroll:true})
    if(cmd==='check'){
      const feedback=root.querySelector('.feedback')
      feedback?.focus({preventScroll:true})
      feedback?.scrollIntoView({block:compact?.matches?'start':'nearest',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
    }
  }
  function changeLayout(){
    if(gen!==generation||submitting)return
    root.querySelector('.focus-map[open]')?.close()
    render()
  }
  compact?.addEventListener?.('change',changeLayout)
  const hide=()=>{if(document.hidden)suspend()}
  const onPageHide=()=>suspend()
  if(canPause){
    suspendActive=suspend
    document.addEventListener?.('visibilitychange',hide)
    window.addEventListener?.('pagehide',onPageHide)
  }
  clearLayout=()=>{
    compact?.removeEventListener?.('change',changeLayout)
    document.removeEventListener?.('visibilitychange',hide)
    window.removeEventListener?.('pagehide',onPageHide)
  }
  // A later sync can reopen this view with the same route options. Consume
  // Resume once so it cannot undo a pause made on a different device.
  const enter=opts.resume
  if(enter)opts.resume=false
  if(canPause&&enter&&a.timing.pausedAt!=null&&!document.hidden)resume()
  else render()
  if(canPause&&document.hidden)suspend()
  if(timed)ticker=setInterval(()=>{
    if(gen!==generation||submitting||gate==='pause')return
    const state=timingState(a)
    if(state.expired)return finish(true)
    if(gateFor(state)!==gate){
      if(current())showGate()
      return
    }
    const label=timerLabel(state)
    for(const id of ['#timer','#map-timer']){
      const span=root.querySelector(id)
      if(span&&span.textContent!==label)span.textContent=label
    }
  },500)
}
export async function summary(root,ui,opts) {
  const a=value('attempt',opts.id)
  if(!a?.score)throw new Error('This session has not been submitted.')
  const qs=await loadAttempt(a),s=a.score
  const flagged=new Set(a.flagged),topics=new Map()
  const names={correct:'Correct',wrong:'Incorrect',skipped:'Skipped',flagged:'Flagged'}
  const answered=s.correct+s.wrong,missed=s.wrong+s.skipped
  const percentage=(count,total)=>total?Math.round(count*1000/total)/10:0
  const pc=percentage(s.correct,s.total)
  const target=a.pass==null?null:Math.ceil(s.total*a.pass/100)
  const shortfall=target===null?0:Math.max(0,target-s.correct)
  const result=a.imported?label(a.originalPassed?'correct':'skipped',a.originalResult):
    target===null?'':label(shortfall?'skipped':'correct',shortfall?'Below practice target':'Target reached')
  const time=timingState(a)
  const session=a.imported?'Imported review · Attempt '+e(a.originalAttempt):
    (a.mode==='mock'?'Mock exam':'Practice')+' · '+date(a.finishedAt,true)+' · '+clock(time.elapsed)+(a.deadline?' active':' elapsed')
  // Keep original question positions for navigation, even when a filter hides rows.
  const rows=qs.map((q,index)=>{
    const status=s.outcomes[q.id],domain=q.domain||'Uncategorized'
    if(!topics.has(domain))topics.set(domain,{domain,correct:0,total:0})
    const topic=topics.get(domain)
    topic.total++
    if(status==='correct')topic.correct++
    return {q,index,status,domain,flag:flagged.has(q.id),
      search:(domain+' '+q.prompt.map(b=>b.text).join(' ')).toLowerCase()}
  })
  const ranked=[...topics.values()].sort((x,y)=>
    (y.total-y.correct)-(x.total-x.correct)||x.correct/x.total-y.correct/y.total)
  const topicRow=({domain,correct,total},index)=>{
    const percent=percentage(correct,total),gap=total-correct
    return `<button type="button" class="result-topic" data-topic-review="${index}" aria-controls="answer-review">
      <span class="result-topic-label"><b>${e(domain)}</b>
      <small>${correct} of ${total} correct${gap?' · '+gap+' to review':''}</small></span>
      <span class="bar" aria-hidden="true"><i style="width:${percent}%"></i></span>
      <strong>${percent}%</strong>${icon('chevron')}<span class="sr-only">Review ${gap?'incorrect and skipped answers':'all answers'} in this topic</span>
    </button>`
  }
  const metrics=[['correct',s.correct,'check'],['wrong',s.wrong,'close'],['skipped',s.skipped,'arrow'],['flagged',flagged.size,'flag']]
  root.innerHTML=`<section class="panel stack result-overview" aria-labelledby="result-title">
    <div class="result-head">
      <div class="score-ring" style="--pc:${pc}%"><b><span class="sr-only">Score </span>${pc}%</b></div>
      <div class="result-copy"><small>${session}</small><h2 id="result-title">${e(a.title)}</h2>
        <div class="row">${result}<span>${s.correct} of ${s.total} correct${a.pass==null?'':' · Target '+e(a.pass)+'%'}</span></div>
      </div>
    </div>
    ${a.deadline&&!a.imported?`<div class="result-timing">
      <span>Limit <b>${clock(time.limit)}</b></span>
      ${a.timing?.overtime?`<span class="${time.extra?'over-limit':''}">Extra time <b>${clock(time.extra)}</b></span>`:''}
      ${time.pauseMs?`<span>Paused <b>${clock(time.pauseMs)}</b></span>`:''}
    </div>`:''}
    <div class="result-metrics">${metrics.map(([key,n,symbol])=>`<button type="button" data-result-filter="${key}" aria-controls="answer-review"
      class="result-metric result-${key}" ${n?'':'disabled'}>
      <span>${icon(symbol)}${names[key]}</span><b>${e(n)}</b>
      <span class="sr-only">${n?'Review these questions':''}</span></button>`).join('')}</div>
    <div class="toolbar result-next">
      <div class="result-insight">${icon('target')}<span>${shortfall&&!a.imported?
        `${shortfall} more correct ${shortfall===1?'answer':'answers'} to reach your target`:
        answered?`${percentage(s.correct,answered)}% accuracy on ${answered} answered ${answered===1?'question':'questions'}`:
        'No questions answered'}</span></div>
      <div class="actions"><button type="button" class="btn" id="retry">${a.mode==='mock'?'New mock exam':'New practice'}</button>
      <button type="button" class="btn primary" data-review="0">Review answers ${icon('arrow')}</button></div>
    </div>
  </section>
  ${ranked.length?`<section class="panel result-topics" aria-labelledby="topic-title">
    <div class="toolbar"><h2 id="topic-title">Topic breakdown</h2>
      ${missed?`<button type="button" class="btn small" data-result-filter="missed" aria-controls="answer-review">Review missed (${missed}) ${icon('arrow')}</button>`:''}</div>
    <p class="muted">${missed?'Topics with the most incorrect or skipped questions come first.':'All questions correct. Select a topic to revisit its answers.'}</p>
    ${ranked.slice(0,4).map(topicRow).join('')}
    ${ranked.length>4?`<details><summary>${ranked.length-4} more ${ranked.length===5?'topic':'topics'}</summary>${ranked.slice(4).map((r,i)=>topicRow(r,i+4)).join('')}</details>`:''}
  </section>`:''}
  <section class="panel stack result-review" id="answer-review" aria-labelledby="answer-title">
    <div class="toolbar"><h2 id="answer-title" tabindex="-1">Answer review</h2>
      <small role="status" class="result-tally"></small></div>
    <div class="result-tools">
      <label>${icon('search')}<input type="search" aria-label="Search question text or number" placeholder="Find a question or number"></label>
      <select aria-label="Review filter"><option value="">All questions</option><option value="missed">Incorrect or skipped</option>
        ${Object.entries(names).map(([key,title])=>`<option value="${key}">${title}</option>`).join('')}</select>
      <select aria-label="Review topic"><option value="">All topics</option>
        ${ranked.map((item,i)=>`<option value="${i}">${e(item.domain)}</option>`).join('')}</select>
      <button type="button" class="btn small" data-reset-review>Reset</button>
    </div>
    <div class="review-list"></div>
    <nav class="course-pager review-pager" aria-label="Answer pages" hidden>
      <button type="button" aria-label="Previous answers">${icon('chevron')}</button>
      <select aria-label="Jump to answer page"></select>
      <button type="button" aria-label="Next answers">${icon('chevron')}</button>
    </nav>
  </section>`
  const filter=root.querySelector('[aria-label="Review filter"]')
  const topic=root.querySelector('[aria-label="Review topic"]')
  const search=root.querySelector('input[type=search]')
  const reset=root.querySelector('[data-reset-review]')
  const pager=root.querySelector('.review-pager')
  const jumps=pager.querySelector('select')
  const [previous,next]=pager.querySelectorAll('button')
  const perPage=window.matchMedia?.('(max-width: 820px)').matches?6:15
  function draw(page=0,anchor){
    const f=filter.value,needle=search.value.trim().toLowerCase()
    const domain=topic.value===''?null:ranked[Number(topic.value)].domain
    const list=rows.filter(item=>{
      if(domain!==null&&domain!==item.domain)return false
      if(f&&!(f==='flagged'?item.flag:f==='missed'?item.status!=='correct':item.status===f))return false
      if(/^#\d+$/.test(needle))return String(item.index+1)===needle.slice(1)
      return !needle||String(item.index+1)===needle||item.search.includes(needle)
    })
    reset.disabled=!(f||needle||domain!==null)
    const pages=Math.ceil(list.length/perPage)
    if(anchor!==undefined)page=Math.max(0,Math.floor(list.findIndex(item=>item.index===anchor)/perPage))
    const start=page*perPage
    pager.hidden=pages<=1
    previous.disabled=page===0
    next.disabled=page+1>=pages
    jumps.innerHTML=Array.from({length:pages},(_,i)=>`<option value="${i}" ${page===i?'selected':''}>${i+1} / ${pages}</option>`).join('')
    const range=pages>1?(start+1)+'–'+Math.min(start+perPage,list.length)+' of '+list.length:list.length+' of '+qs.length
    root.querySelector('.result-tally').textContent=range+(qs.length===1?' question':' questions')
    root.querySelector('.review-list').innerHTML=list.slice(start,start+perPage).map(({q,status,index,flag,domain})=>{
      const answer=a.answers[q.id]?.join(', ')||'—'
      return `<button type="button" class="review result-answer" data-review="${index}">
        <b class="result-number"><span class="sr-only">Question </span>${index+1}</b>
        <span class="grow"><small>${flag?icon('flag')+'<span class="sr-only">Flagged · </span>':''}${e(domain)}</small>
          <span>${e(shortPrompt(q))}</span>
          <small>${status==='skipped'?'No answer':'Your answer '+e(answer)}${status==='correct'?'':' · Correct answer '+e(q.key.join(', '))}</small></span>
        ${label(status,names[status])}${icon('chevron')}</button>`
    }).join('')||'<p class="muted">No matching questions. Try another filter or reset the list.</p>'
  }
  // Keep the learner's search, topic and original position when a review
  // question returns to the list, even if the viewport now fits fewer rows.
  const saved=opts.reviewState
  if(saved){
    filter.value=saved.filter
    topic.value=saved.topic
    search.value=saved.search
  }
  draw(0,saved?.index)
  if(saved)window.requestAnimationFrame?.(()=>{
    if(!root.isConnected)return
    const anchor=root.querySelector(`.result-answer[data-review="${saved.index}"]`)||root.querySelector('#answer-title')
    anchor.focus({preventScroll:true})
    anchor.scrollIntoView({block:'center'})
  })
  function turn(page){
    draw(page)
    const first=root.querySelector('.result-answer')
    first?.focus({preventScroll:true})
    first?.scrollIntoView({block:'start'})
  }
  jumps.onchange=()=>turn(jumps.selectedIndex)
  previous.onclick=()=>turn(jumps.selectedIndex-1)
  next.onclick=()=>turn(jumps.selectedIndex+1)
  topic.onchange=filter.onchange=search.oninput=()=>draw()
  root.querySelector('#retry').onclick=()=>ui.go(a.mode,{courseId:a.courseId,testId:a.testId||(a.mode==='mock'?'mix':null)})
  root.onclick=ev=>{
    const b=ev.target.closest('button')
    if(!b)return
    const {review,resultFilter,topicReview}=b.dataset
    if(review!==undefined){
      const index=Number(review)
      const reviewState=b.classList.contains('result-answer')?
        {index,filter:filter.value,topic:topic.value,search:search.value}:undefined
      return ui.go('quiz',{id:a.id,index,reviewState})
    }
    if(b!==reset&&resultFilter===undefined&&topicReview===undefined)return
    const choice=ranked[topicReview]
    search.value=''
    topic.value=topicReview??''
    filter.value=resultFilter??(choice&&choice.total>choice.correct?'missed':'')
    draw()
    if(b===reset)search.focus()
    else{
      root.querySelector('#answer-title').focus({preventScroll:true})
      root.querySelector('#answer-review').scrollIntoView({block:'start'})
    }
  }
}

