import wasm, {mount_app,set_page,correct} from './prepdeck.js'
import {prepare,signOut,split} from './transport.js'
import {store,all,init,attempts,put,value,whenChanged,courses,startImages,conflictDrafts,refresh,waiting,closeStudy} from './data.js'
import {pct,installGrader,timingState} from './engine.js'
import {e,icon,button as btn,date,modal,close,toast,confirm,courseOptions,busyButton,loadingView,clock,dismissPageNotice} from './ui.js'
import {setup,openAttempt,summary,leaveQuiz,checkExpired,practiceSize} from './quiz.js'

import {adminPanel,loginScreen,openAccount,prepareInvite} from './account.js'

const $=x=>document.querySelector(x)
const student=()=>store.session?.user?.role==='student'
const permissions=()=>store.session?.user?.access?.permissions||{}
const canEdit=()=>!student()||permissions().editCourses===true
const directory=()=>!store.session?.local&&(!student()||!!permissions().manageUsers||!!permissions().viewResults)
const restricted=page=>(page==='manage'&&!canEdit())||(page==='students'&&!directory())
const roleLabel=()=>student()?({admin:'Admin',editor:'Editor'}[store.session.user.access?.role]||'User'):'Owner'
const canStudy=id=>!!id&&(canEdit() || store.catalog.courses.some(c=>c.id===id))
const nav=new Set(['home','practice','mock','bookmark','history','chart','manage','students','settings'])
let view='home',options={},token=0,previous=0,refreshing=false
let locked=false,expiresAt=0,expiryTimer,syncTimer
const historyFilter={query:'',status:'all',mode:'',page:0}
const savedFilter={query:'',page:0}
const logoutKey='prepdeck:pending-logout'
// This marker contains only the expected account ID. A reload while offline
// must not silently reopen the Worker session the user asked to end.
function logoutMarker(action='read',id=''){
  if(split())return ''
  for(const name of ['localStorage','sessionStorage']){
    try{
      const disk=window[name]
      if(action==='start'){disk.setItem(logoutKey,id);return id}
      const current=disk.getItem(logoutKey)
      if(action==='read'&&current)return current
      if(action==='finish'&&current===id)disk.removeItem(logoutKey)
    } catch { /* Storage can be unavailable in a restricted profile. */ }
  }
  return ''
}
function lockMessage(title,text,action=''){
  const root=$('#root')
  root.innerHTML=`<div class="loading"><section class="panel stack login" role="status">
    <img src="./mark.svg" width="44" height="44" alt="">
    <h1 tabindex="-1">${e(title)}</h1><p>${e(text)}</p>${action}</section></div>`
  root.querySelector('h1')?.focus({preventScroll:true})
}
function lockScreen(){
  locked=true
  historyFilter.query=savedFilter.query=''
  ++token
  clearTimeout(expiryTimer)
  clearInterval(syncTimer)
  leaveQuiz()
  options={}
  view='locked'
  document.title='Prepdeck · Locked'
  document.body.classList.remove('open','in-quiz','quiz-focus')
  const dialog=$('#modal')
  dialog.returnValue=''
  dialog.close()
  for(const el of [dialog,$('#toast')]){
    el.hidden=true
    el.replaceChildren()
  }
  $('#root').replaceChildren()
  window.dispatchEvent(new Event('prepdeck:locked'))
}
function expire(){
  if(locked||!store.session?.user||store.session.local)return
  lockScreen()
  void closeStudy()
  lockMessage('Sign in again','Your session ended or your access changed. Saved drafts will retry when you sign in to the same account.',
    '<a class="btn primary" href="./">Continue to Prepdeck</a>')
}
function expired(){
  if(expiresAt&&Date.now()>=expiresAt)expire()
  return locked
}
async function endSession(id){
  if(locked)return
  lockScreen()
  logoutMarker('start',id)
  lockMessage('Signing out…','This screen is locked.')
  await closeStudy(true)
  async function revoke(){
    try{
      const complete=await signOut(id)
      logoutMarker('finish',id)
      if(!complete)lockMessage('Account changed','Another account is active in this browser. Its session was left alone.',
        '<a class="btn primary" href="./">Continue to Prepdeck</a>')
    }catch{
      lockMessage('Screen locked','Sign-out could not be confirmed. Reconnect and retry before sharing this browser, or clear this site’s cookies.',
        '<button type="button" class="btn primary" id="retry-logout">Retry sign-out</button>')
      $('#retry-logout').onclick=()=>{
        lockMessage('Signing out…','This screen is locked.')
        void revoke()
      }
    }
  }
  await revoke()
}
window.addEventListener('prepdeck:expired',expire)
window.addEventListener('storage',event=>{
  if(event.key===logoutKey&&event.newValue===store.session?.user?.id&&!split())expire()
})
const ui={e,icon,modal,close,toast,confirm,go,updateBadges,rerender:()=>go(view,options,true)}
let syncError=''
const syncStatus=(err=syncError)=>{
  if(locked)return
  syncError=err
  const el=$('#sync')
  if(el){
    const state=err?'error':waiting()?'pending':store.session?.local?'local':'synced'
    if(el.dataset.state!==state){
      el.dataset.state=state
      el.innerHTML=err?'<button type="button" data-action="sync" aria-label="Sync interrupted. Retry sync"><i class="dot bad"></i>Retry sync</button>':
        `<i class="dot ${state==='pending'?'pending':''}"></i>${state==='pending'?'Saving…':state==='local'?'Local':'Synced'}`
    }
    el.title=err||(state==='pending'?'Saving changes':state==='local'?'Saved on this PC':'Progress synced')
  }
}
const reportSync=(err='')=>{syncStatus(err);if(err)toast(err)}
whenChanged(reportSync)
const prefs=()=>value('settings','preferences')||{}
function applyTheme(){
  const data=document.documentElement.dataset, p=prefs()
  data.theme=p.theme==='dark'?'dark':'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',data.theme==='dark'?'#151921':'#fdfcf9')
  data.font=['classic','expressive'].includes(p.font)?p.font:'modern'
  data.reading=p.reading==='large'?'large':'standard'
}
function updateBadges(){
  if(!$('#countSaved'))return
  $('#countSaved').textContent=visibleBookmarks().length||''
  syncStatus()
}
const compactMenu=window.matchMedia?.('(max-width:820px),(max-width:1020px) and (max-height:540px)')
let returnToMenu
function setMenu(open,trigger){
  if(open)returnToMenu=trigger
  document.body.classList.toggle('open',open)
  for(const section of document.querySelectorAll('#root > main,.study-dock,.skip-content'))section.inert=open
  const rail=$('#rail')
  if(rail){
    rail.inert=!!compactMenu?.matches&&!open
    if(open){
      rail.setAttribute('role','dialog')
      rail.setAttribute('aria-modal','true')
      rail.setAttribute('aria-label','Study menu')
    }else{
      rail.removeAttribute('role')
      rail.removeAttribute('aria-modal')
      rail.removeAttribute('aria-label')
    }
  }
  for(const button of document.querySelectorAll('.mobile [data-action=menu],.study-dock [data-action=menu]')){
    button.setAttribute('aria-controls','rail')
    button.setAttribute('aria-expanded',String(open))
  }
  if(open)($('#rail .nav-link[aria-current]')||$('#rail .nav-link'))?.focus()
  else if(returnToMenu){
    returnToMenu.focus({preventScroll:true})
    returnToMenu=null
  }
}
compactMenu?.addEventListener?.('change',()=>{if($('#rail'))setMenu(false)})
document.addEventListener('keydown',event=>{
  if(!document.body.classList.contains('open')||$('dialog[open]'))return
  if(event.key==='Escape'){
    event.preventDefault()
    setMenu(false)
  }else if(event.key==='Tab'){
    const first=$('#rail .brand'),last=$('#rail nav button:last-of-type')
    if(first&&last&&document.activeElement===(event.shiftKey?first:last)){
      event.preventDefault()
      ;(event.shiftKey?last:first).focus()
    }
  }
})
async function go(page,opts={},hold=false) {
  if(expired())return
  if(restricted(page))return
  if(page!==view)dismissPageNotice()
  const current=++token
  leaveQuiz(view==='quiz'&&page!=='quiz'&&!hold)
  setMenu(false)
  document.body.classList.toggle('in-quiz',page==='quiz')
  view=page;options=opts
  set_page(page,page==='home'?dashboard():undefined)
  updateBadges()
  const root=document.createElement('div')
  root.className='stack view'
  const content=$('#content')
  if(!hold){
    if(!['home','history','bookmark','settings'].includes(page))content.innerHTML=loadingView(page)
    window.scrollTo(0,0)
    if(current>1)$('main')?.focus({preventScroll:true})
  }
  try{
    if(page==='home'){content.replaceChildren();return}
    if(page==='practice'||page==='mock')await setup(root,ui,page,opts)
    if(page==='quiz')await openAttempt(root,ui,opts)
    if(page==='result')await summary(root,ui,opts)
    if(page==='history')historyView(root)
    if(page==='bookmark')bookmarks(root)
    if(page==='settings')settings(root,opts.admin)
    if(page==='chart')await (await import('./insights.js')).insights(root,ui)
    if(page==='students')await (await import('./students.js')).students(root,ui)
    if(page==='manage')await (await import('./manage.js')).manage(root,ui)
    if(current===token)content.replaceChildren(root)
  } catch(err) {
    if(current===token)content.innerHTML=`<div class="panel empty"><h2>Couldn’t open this screen</h2><p>${e(err.message)}</p>${btn('home','Back to overview')}</div>`
    console.error(err)
  }
}
function empty(root,title,detail,action='practice',cta='Start practice'){
  root.innerHTML=`<div class="panel empty">${icon('book')}<h2>${e(title)}</h2><p>${e(detail)}</p>${btn(action,cta,'primary')}</div>`
}
// Send compact course totals to Leptos. Questions and images stay lazy.
function dashboard(){
  const seen=new Map(),last=new Map(),latest=new Map()
  let completed=0,correct=0,answered=0,resume=null
  for(const a of attempts()){
    if(!last.has(a.courseId))last.set(a.courseId,a.updatedAt||0)
    if(!a.score){
      if(!canStudy(a.courseId))continue
      resume??={id:a.id,title:a.title,paused:timingState(a).paused,position:a.position+1,code:a.examCode||'',answered:Object.values(a.answers).filter(v=>v.length).length,total:a.ids.length}
      continue
    }
    if(!latest.has(a.courseId))latest.set(a.courseId,pct(a.score.correct,a.score.total))
    completed++
    correct+=a.score.correct
    answered+=a.score.correct+a.score.wrong
    if(!seen.has(a.courseId))seen.set(a.courseId,new Set())
    const used=seen.get(a.courseId)
    for(const [id,picks] of Object.entries(a.answers))if(picks.length)used.add(id)
  }
  return JSON.stringify({student:!canEdit(),favorite:prefs().favorite||'',practice_size:practiceSize(),completed,correct,answered,resume,
    courses:courses().map(c=>({id:c.id,title:c.title,code:c.examCode,instructor:c.instructor||'',
      count:Math.max(0,c.tests.reduce((s,t)=>s+t.questionCount,0)),tests:c.tests.length,
      seen:seen.get(c.id)?.size||0,latest:latest.get(c.id),last:Math.max(0,last.get(c.id)||0)}))})
}
// Keep filters in this profile's live tab. Render one small page, including
// when a remote refresh changes the list while the learner is reading.
function studyList(root,items,state,match,renderRow,noun){
  const search=root.querySelector('input[type=search]')
  const rows=root.querySelector('.rows')
  const pager=root.querySelector('.study-pages')
  const [back,next]=pager.querySelectorAll('button')
  const range=pager.querySelector('small')
  const size=10
  let filtered
  function draw(turn=false){
    const total=filtered.length
    state.page=Math.min(state.page,Math.max(0,Math.ceil(total/size)-1))
    const start=state.page*size,end=Math.min(total,start+size)
    rows.innerHTML=filtered.slice(start,end).map(renderRow).join('')||
      `<p class="muted" role="status">No matching ${noun}. Change your filters to try again.</p>`
    pager.hidden=total<=size
    back.disabled=start===0
    next.disabled=end===total
    range.textContent=`${start+1}–${end} of ${total}`
    if(turn){
      rows.focus({preventScroll:true})
      rows.scrollIntoView({block:'start'})
    }
  }
  function filter(reset=true){
    if(reset)state.page=0
    state.query=search.value
    const term=state.query.trim().toLowerCase()
    filtered=items.filter(item=>match(item,term))
    draw()
  }
  search.value=state.query
  search.oninput=()=>filter()
  for(const control of root.querySelectorAll('select')){
    control.value=state[control.name]
    control.onchange=()=>{state[control.name]=control.value;filter()}
  }
  back.onclick=()=>{state.page=Math.max(0,state.page-1);draw(true)}
  next.onclick=()=>{state.page++;draw(true)}
  filter(false)
}
function listArea(noun){
  return `<div class="panel rows study-rows" role="region" aria-label="${noun}" tabindex="-1"></div>
    <nav class="study-pages" aria-label="${noun} pages" hidden>
    <button class="btn small" type="button">${icon('back')} Previous</button>
    <small role="status"></small><button class="btn small" type="button">Next ${icon('arrow')}</button></nav>`
}
function historyView(root) {
  const list=attempts()
  if(!list.length)return empty(root,'Your history starts here','Completed tests and unfinished sessions will appear here.')
  root.innerHTML=`<div class="history-tools">
    <label class="search">${icon('search')}<input type="search" aria-label="Search history" placeholder="Exam or session…"></label>
    <select name="status" aria-label="Session status"><option value="all">All sessions</option><option value="incomplete">In progress</option><option value="done">Completed</option></select>
    <select name="mode" aria-label="Study mode"><option value="">All modes</option><option value="practice">Practice</option><option value="mock">Mock exams</option></select>
    ${btn('sync',icon('sync')+'<span>Refresh</span>','small','', 'aria-label="Refresh history"')}</div>${listArea('History')}`
  const match=(a,term)=>
    (historyFilter.status==='all'||!!a.score===(historyFilter.status==='done'))&&(!historyFilter.mode||historyFilter.mode===a.mode)
    && (a.examCode+' '+a.title).toLowerCase().includes(term)
  studyList(root,list,historyFilter,match,a=>{
      const count=Object.values(a.answers).filter(v=>v.length).length
      const detail=a.score?a.score.correct+' correct · '+a.score.wrong+' incorrect · '+a.score.skipped+' skipped':count+' of '+a.ids.length+' answered'
      const time=timingState(a)
      const status=time.paused?'Paused':a.timing?.overtime&&!time.remaining?'Extra time':'In progress'
      const timing=a.imported||!a.deadline?'':a.score?
        ' · '+clock(time.elapsed)+' active'+(time.extra?' · +'+clock(time.extra)+' extra':''):
        ' · Q'+(a.position+1)+(time.paused?' · '+(time.remaining?clock(time.remaining)+' left':'+'+clock(time.extra)+' extra'):'')
      const open=canStudy(a.courseId)
      return `<div class="list-row"><div class="grow"><small>${e(a.examCode)} · ${a.mode==='practice'?'Practice':'Mock exam'} · ${a.imported?'Imported review':date(a.updatedAt,true)}</small><h3>${e(a.title)}</h3>
      <small>${e(detail+timing)}</small></div><div class="actions"><b class="pill">${a.score?pct(a.score.correct,a.score.total)+'%':status}</b>${open?btn(a.score?'result':'resume',a.score?'Results':'Resume','small',a.id):'<small>Course no longer shared</small>'}</div></div>`
  },'sessions')
}
const visibleBookmarks=()=>all('bookmark').filter(r=>canStudy(value('attempt',r.value.attemptId)?.courseId))
function bookmarks(root){
  const list=visibleBookmarks().sort((a,b)=>b.updatedAt-a.updatedAt)
  if(!list.length)return empty(root,'No bookmarks yet','Select the bookmark icon on a question to find it here later.')
  root.innerHTML=`<label class="search saved-search">${icon('search')}<input type="search" aria-label="Search bookmarks" placeholder="Question, topic or exam…"></label>${listArea('Bookmarks')}`
  studyList(root,list,savedFilter,({value:b},term)=>(b.examCode+' '+b.domain+' '+b.title).toLowerCase().includes(term),
    ({id,value:b})=>`<div class="list-row"><div class="grow"><small>${e(b.examCode)} · ${e(b.domain)}</small><h3>${e(b.title)}</h3></div><div class="actions">${btn('savedQ','Review','small',id)}${btn('removeSaved',icon('bookmark'),'selected iconBtn',id,'aria-label="Remove bookmark"')}</div></div>`,'bookmarks')
}
let installOffer
window.addEventListener('beforeinstallprompt',event=>{
  if(!event.prompt)return
  event.preventDefault()
  installOffer=event
  const button=$('#install-app')
  if(button)button.hidden=false
})
window.addEventListener('appinstalled',()=>{
  installOffer=null
  $('#install-app')?.remove()
})
function settings(root,admin=false){
  const p=prefs(),local=store.session.local,drafts=conflictDrafts(),learner=student()
  root.innerHTML=`<div class="panel stack"><h2>Preferences</h2>
    <form class="stack"><div class="grid2"><label class="field">Appearance<select name="theme"><option value="light">Light</option><option value="dark" ${p.theme==='dark'?'selected':''}>Dark</option></select></label>
    <label class="field">Default practice size<input type="number" name="size" min="1" max="500" value="${e(p.size||10)}" required></label></div>
    <div class="grid2"><label class="field">Typography<select name="font"><option value="modern">Geist</option><option value="expressive" ${p.font==='expressive'?'selected':''}>Bricolage Grotesque &amp; Figtree</option><option value="classic" ${p.font==='classic'?'selected':''}>DM Sans</option></select></label>
    <label class="field">Question and answer text<select name="reading"><option value="standard">Standard</option><option value="large" ${p.reading==='large'?'selected':''}>Large</option></select></label></div>
    <label class="field">Preferred course<select name="favorite">${courseOptions(courses(),p.favorite)}</select></label>
    <div class="actions"><button class="btn primary">Save preferences</button>
    <button type="button" id="install-app" class="btn" ${installOffer?'':'hidden'}>${icon('download')} Install Prepdeck</button></div></form></div>
    ${local||learner?'':'<section id="admin-panel" class="panel stack"></section>'}
    ${learner?`<div class="panel stack"><h2>${roleLabel()} account</h2>
      <p>Signed in as <b>${e(store.session.user.login)}</b>. The owner and people with results access can see your scores. Your answers and bookmarks stay in your profile.</p>
      <p class="muted">Sign in with this username on another device to continue. Ask the owner for a new link if you need to reset your password.</p>
      <div class="actions">${btn('sync',icon('sync')+' Check for updates')}${btn('logout','Sign out')}</div></div>`:`
    <div class="panel stack"><h2>Data & sync</h2><p>${local?'Progress is saved to SQLite on this computer. All browsers using this local address share one profile.':'Progress is saved to your private D1 database. Sign in with GitHub or your owner password to continue on another device.'}</p>
    <div class="actions">${btn('sync',icon('sync')+' Check for updates')}${btn('backup',icon('download')+' Export progress')}${btn('restore','Restore progress')}<input hidden type="file" accept=".json" id="fileRestore"></div>
    <small>Use a progress file when moving to a new installation of the same question bank.</small></div>
    ${drafts.length?`<div class="panel stack"><h2>Conflicting edits</h2><p>A different browser saved changes first. You can download your ${drafts.length} local draft(s) as JSON and compare them with the current records. Apply any changes manually in the editor.</p><div>${btn('drafts','Download drafts')}</div></div>`:''}
    <div class="panel stack"><h2>Course defaults</h2><p>Set the target score and timer for each course. These defaults apply to everyone studying that course. Targets are practice settings, not official exam results.</p><div>${btn('manage','Manage courses '+icon('arrow'))}</div></div>
    ${local?'':`<div>${btn('logout','Sign out')}</div>`}`}`
  root.querySelector('#install-app').onclick=async ev=>{
    if(!installOffer)return
    const offer=installOffer
    installOffer=null
    ev.currentTarget.hidden=true
    try{await offer.prompt()}catch{toast('Use your browser menu to install Prepdeck.')}
  }
  root.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault()
    const fields=Object.fromEntries(new FormData(ev.target))
    const restore=busyButton(ev.submitter,'Saving…')
    try {await put('settings','preferences',{...fields,size:Number(fields.size)});applyTheme();toast('Preferences saved',true)} catch(err){toast(err.message)}
    finally{restore()}
  }
  if(learner)return
  if(!local)adminPanel(root.querySelector('#admin-panel'),admin)
  root.querySelector('#fileRestore').onchange=async ev=>{
    const file=ev.target.files[0];ev.target.value=''
    if(!file||!await confirm('Restore saved work?','Import missing records from this backup. Existing records are kept.','Restore'))return
    const restore=busyButton(root.querySelector('[data-action=restore]'),'Restoring…')
    try{
      const {added,skipped,reasons}=await (await import('./backup.js')).importData(file)
      applyTheme();ui.rerender();toast('Restored '+added+' records. Skipped '+skipped+'. '+reasons.join(' '))
    }catch(err){toast(err.message)}finally{restore()}
  }
}
async function sync(force=false) {
  if(expired()||refreshing||!store.session?.user)return
  refreshing=true
  try{
    const before=view==='quiz'?value('attempt',options.id):null
    const remote=await refresh()
    previous=Date.now()
    if(expired())return
    const graded=await checkExpired(view==='quiz'?options.id:null)
    if(expired())return
    const changed=remote||graded
    if(remote)applyTheme()
    syncStatus('')
    if(view==='quiz'&&before&&remote&&before!==value('attempt',options.id)){
      close()
      await ui.rerender()
      toast('Updated this session from another browser.')
    }else if(changed&&!$('#modal').open&&['home','history','bookmark'].includes(view)){
      await ui.rerender()
    }
    if(force)toast('Up to date',true)
  }catch(err){reportSync(err.message)}
  finally{refreshing=false}
}
document.addEventListener('click',async ev=>{
  if(expired())return
  const b=ev.target.closest('[data-action]')
  if(!b||b.disabled||ev.defaultPrevented)return
  const {action:a,id}=b.dataset
  let restore
  try{
    if(restricted(a)||(student()&&['backup','restore','drafts'].includes(a)))return
    if((a==='practice'||a==='mock')&&(view==='practice'||view==='mock')&&a!==view){
      const courseId=$('.builder select[name=course]')?.value
      return go(a,courseId?{courseId}:{})
    }
    if(a==='skip')return $('main')?.focus()
    if(nav.has(a)){
      if(a===view&&['settings','practice','mock','students','manage'].includes(a)){
        setMenu(false)
        window.scrollTo(0,0)
        return
      }
      return go(a)
    }
    if(a==='course'||a==='course-mock')return go(a==='course'?'practice':'mock',{courseId:id})
    if(a==='menu')setMenu(!document.body.classList.contains('open'),b)
    if(a==='sync'){
      restore=busyButton(b,b.closest('.history-tools')?'':b.closest('#sync')?'Retrying…':'Checking for updates…')
      return await sync(true)
    }
    if(a==='warm')return go('practice',{courseId:$('#quick').value,quick:true})
    if(a==='resume')return go('quiz',{id,resume:true})
    if(a==='result')return go('result',{id})
    if(a==='savedQ') {
      const entry=value('bookmark',id)
      if(entry)return go('quiz',{id:entry.attemptId,bookmarkId:id})
    }
    if(a==='removeSaved'){await put('bookmark',id,null);ui.rerender()}
    if(a==='drafts'){
      const link=document.createElement('a')
      link.href=URL.createObjectURL(new Blob([JSON.stringify(conflictDrafts(),null,2)],{type:'application/json'}))
      link.download='prepdeck-conflicts.json';link.click()
      setTimeout(()=>URL.revokeObjectURL(link.href),15000)
    }
    if(a==='backup'){restore=busyButton(b,'Exporting…');await (await import('./backup.js')).exportData()}
    if(a==='restore')$('#fileRestore').click()
    if(a==='login')location.replace(new URL('.',location.href))
    if(a==='logout'&&store.session?.user&&!store.session.local)await endSession(store.session.user.id)
  } catch(err){toast(err.message)}finally{restore?.()}
})
async function main(){
  try{
    const pendingLogout=logoutMarker()
    if(pendingLogout){
      history.replaceState(null,'',location.pathname)
      return await endSession(pendingLogout)
    }
    const status=$('#boot-status')
    const retry=$('.boot-help a')
    if(retry)retry.onclick=event=>{event.preventDefault();location.reload()}
    window.addEventListener('hashchange',()=>{
      const hash=location.hash.slice(1)
      if(new URLSearchParams(hash).has('invite')||['student','admin','students','owner'].includes(hash))location.reload()
    })
    if(await prepareInvite($('#root')))return
    let loginError=''
    if(status)status.textContent='Checking your session…'
    try{await prepare()}catch(err){loginError=err.message}
    // Only authenticated sessions need the Rust UI. Compile it while fetching study data.
    await init(deadline=>{
      if(!store.session.local&&deadline){
        expiresAt=deadline
        if(expired())return
        expiryTimer=setTimeout(expire,expiresAt-Date.now())
      }
      if(status)status.textContent='Preparing your workspace…'
      return wasm()
    })
    if(expired())return
    previous=Date.now()
    if(!store.session.user){
      if(location.hash==='#students')sessionStorage.setItem('prepdeck:students','open')
      const error=loginError||(location.search.includes('auth=')?'Sign-in failed. Use the GitHub account configured for this library.':'')
      return await loginScreen($('#root'),store.session.configured,error)
    }
    const roster=directory()&&(location.hash==='#students'||sessionStorage.getItem('prepdeck:students')==='open')
    if(!store.session.local){
      sessionStorage.removeItem('prepdeck:students')
      if(['#students','#owner'].includes(location.hash))history.replaceState(null,'',location.pathname)
    }
    const account=!store.session.local&&openAccount()&&!student()
    applyTheme()
    installGrader(correct)
    mount_app(store.session.user.login,!!store.session.local,date(Date.now()),roleLabel(),canEdit(),directory())
    startImages()
    window.addEventListener('attemptconflict',ev=>{
      if((view==='quiz'||view==='result')&&options.id===ev.detail){
        close();go('history')
      }
    })
    window.addEventListener('pageshow',event=>{
      if(event.persisted&&!store.session?.local&&!locked){
        expire()
        location.reload()
      }
    })
    if(roster)await go('students')
    else if(account)await go('settings',{admin:true})
    else await go('home')
    if(await checkExpired() && view==='home')await ui.rerender()
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()})
    window.addEventListener('online',()=>{if(!store.session?.local)sync()})
    window.addEventListener('offline',()=>{
      if(!store.session?.local)reportSync('Offline. Keep this tab open. Changes will retry when connected.')
    })
    if(locked)return
    syncTimer=setInterval(()=>{
      if(document.hidden||!store.session?.user)return
      const expired=attempts().some(a=>!a.score&&a.deadline&&timingState(a).expired&&!(view==='quiz'&&options.id===a.id))
      if(!expired&&!store.session.local&&window.navigator?.onLine===false)return
      if(waiting()||expired||Date.now()-previous>30000){previous=Date.now();sync()}
    },3000)
  }catch(err){
    if(locked)return
    $('#root').innerHTML=`<div class="loading"><div class="panel stack"><h2>Couldn’t open the library</h2><p>${e(err.message)}</p><a href="./" class="btn primary">Try again</a></div></div>`
    console.error(err)
  }
}
// The GitHub Pages redirect and other applications on its origin stay out of scope.
if(window.navigator?.serviceWorker && location.pathname==='/' && window.isSecureContext){
  window.addEventListener('load',()=>{
    window.navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'})
      .catch(()=>{ /* The study interface works without persistent browser storage. */ })
  },{once:true})
}
main()

