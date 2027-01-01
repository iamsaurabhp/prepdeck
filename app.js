import wasm, {mount_app,set_page,correct} from './prepdeck.js'
import {prepare,signOut} from './transport.js'
import {store,all,init,attempts,put,value,whenChanged,courses,startImages,conflictDrafts,refresh,waiting,flush} from './data.js'
import {pct,installGrader} from './engine.js'
import {e,icon,button as btn,date,modal,close,toast,confirm,courseOptions} from './ui.js'
import {setup,openAttempt,summary,leaveQuiz,checkExpired} from './quiz.js'

import {adminPanel,loginScreen,openAccount} from './account.js'

const $=x=>document.querySelector(x)
const nav=new Set(['home','practice','mock','bookmark','history','chart','manage','settings'])
let view='home',options={},token=0,previous=0,refreshing=false
const ui={e,icon,modal,close,toast,confirm,go,rerender:()=>go(view,options,true)}
const syncStatus=(err='')=>{
  const el=$('#sync')
  if(el&&el.dataset.action!=='login'){
    el.innerHTML=`<i class="dot ${err?'bad':waiting()?'pending':''}"></i>${err?'Sync interrupted':waiting()?'Saving…':store.session?.local?'Saved on this PC':'Synced'}`
    el.title=err||'Check for updates'
  }
  if(err)toast(err)
}
whenChanged(syncStatus)
const prefs=()=>value('settings','preferences')||{}
function applyTheme(){
  document.documentElement.dataset.theme=prefs().theme||'light'
}
function updateBadges(){
  if(!$('#countSaved'))return
  $('#countSaved').textContent=all('bookmark').length||''
  syncStatus()
}
async function go(page,opts={},hold=false) {
  const current=++token
  leaveQuiz()
  document.body.classList.remove('open')
  document.body.classList.toggle('in-quiz',page==='quiz')
  view=page;options=opts
  set_page(page,page==='home'?dashboard():undefined)
  updateBadges()
  const root=document.createElement('div')
  root.className='stack view'
  const content=$('#content')
  if(!hold){content.innerHTML='<div class="loading">Loading…</div>';window.scrollTo(0,0)}
  try{
    if(page==='home'){content.replaceChildren();return}
    if(page==='practice'||page==='mock')await setup(root,ui,page,opts)
    if(page==='quiz')await openAttempt(root,ui,opts)
    if(page==='result')await summary(root,ui,opts)
    if(page==='history')historyView(root)
    if(page==='bookmark')bookmarks(root)
    if(page==='settings')settings(root,opts.admin)
    if(page==='chart')await (await import('./insights.js')).insights(root,ui)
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
  const seen=new Map(),last=new Map()
  let completed=0,correct=0,answered=0,resume=null
  for(const a of attempts()){
    if(!last.has(a.courseId))last.set(a.courseId,a.updatedAt||0)
    if(!a.score){
      resume??={id:a.id,title:a.title,code:a.examCode||'',answered:Object.values(a.answers).filter(v=>v.length).length,total:a.ids.length}
      continue
    }
    completed++
    correct+=a.score.correct
    answered+=a.score.correct+a.score.wrong
    if(!seen.has(a.courseId))seen.set(a.courseId,new Set())
    const used=seen.get(a.courseId)
    for(const [id,picks] of Object.entries(a.answers))if(picks.length)used.add(id)
  }
  return JSON.stringify({favorite:prefs().favorite||'',completed,correct,answered,resume,
    courses:courses().map(c=>({id:c.id,title:c.title,code:c.examCode,instructor:c.instructor||'',
      count:Math.max(0,c.tests.reduce((s,t)=>s+t.questionCount,0)),tests:c.tests.length,
      seen:seen.get(c.id)?.size||0,last:Math.max(0,last.get(c.id)||0)}))})
}
function historyView(root) {
  const list=attempts()
  if(!list.length)return empty(root,'Your history starts here','Completed tests and unfinished sessions will appear here.')
  root.innerHTML=`<div class="toolbar"><select aria-label="Session status"><option value="all">All sessions</option><option value="incomplete">In progress</option><option value="done">Completed</option></select>${btn('sync',icon('sync')+' Refresh','small')}</div><div class="panel rows"></div>`
  const draw=()=>{
    const mode=root.querySelector('select').value
    root.querySelector('.rows').innerHTML=list.filter(a=>mode==='all'||!!a.score===(mode==='done')).map(a=>{
      const count=Object.values(a.answers).filter(v=>v.length).length
      return `<div class="list-row"><div class="grow"><small>${e(a.examCode)} · ${a.mode==='practice'?'Practice':'Mock exam'} · ${a.imported?'Imported review':date(a.updatedAt,true)}</small><h3>${e(a.title)}</h3>
      <small>${a.score?a.score.correct+' correct · '+a.score.wrong+' incorrect · '+a.score.skipped+' skipped':count+' of '+a.ids.length+' answered'}</small></div><div class="actions"><b class="pill">${a.score?pct(a.score.correct,a.score.total)+'%':'In progress'}</b>${btn(a.score?'result':'resume',a.score?'Results':'Resume','small',a.id)}</div></div>`
    }).join('')||'<p class="muted">No sessions match this filter.</p>'
  }
  root.querySelector('select').onchange=draw;draw()
}
function bookmarks(root){
  const list=all('bookmark').sort((a,b)=>b.updatedAt-a.updatedAt)
  if(!list.length)return empty(root,'No bookmarks yet','Select the bookmark icon on a question to find it here later.')
  root.innerHTML=`<div class="panel rows">${list.map(({id,value:b})=>`<div class="list-row"><div class="grow"><small>${e(b.examCode)} · ${e(b.domain)}</small><h3>${e(b.title)}</h3></div>${btn('savedQ','Review','small',id)}${btn('removeSaved',icon('bookmark'),'selected iconBtn',id,'aria-label="Remove bookmark"')}</div>`).join('')}</div>`
}
function settings(root,admin=false){
  const p=prefs(),local=store.session.local,drafts=conflictDrafts()
  root.innerHTML=`<div class="panel stack"><h2>Preferences</h2>
    <form class="stack"><div class="grid2"><label class="field">Appearance<select name="theme"><option value="light">Light</option><option value="dark" ${p.theme==='dark'?'selected':''}>Dark</option></select></label>
    <label class="field">Default practice size<input type="number" name="size" min="1" max="500" value="${e(p.size||10)}" required></label></div>
    <label class="field">Preferred course<select name="favorite">${courseOptions(courses(),p.favorite)}</select></label>
    <div><button class="btn primary">Save preferences</button></div></form></div>
    ${local?'':'<section id="admin-panel" class="panel stack"></section>'}
    <div class="panel stack"><h2>Data & sync</h2><p>${local?'Progress is saved to SQLite on this computer. All browsers using this local address share one profile.':'Progress is saved to your private D1 database. Sign in with GitHub or your admin password to continue on another device.'}</p>
    <div class="actions">${btn('sync',icon('sync')+' Check for updates')}${btn('backup',icon('download')+' Export progress')}${btn('restore','Restore progress')}<input hidden type="file" accept=".json" id="fileRestore"></div>
    <small>Use a progress file when moving to a new installation of the same question bank.</small></div>
    ${drafts.length?`<div class="panel stack"><h2>Conflicting edits</h2><p>A different browser saved changes first. You can download your ${drafts.length} local draft(s) as JSON and compare them with the current records. Apply any changes manually in the editor.</p><div>${btn('drafts','Download drafts')}</div></div>`:''}
    <div class="panel stack"><h2>Course defaults</h2><p>Set a personal target score and timer separately for each course. Targets are practice settings, not official exam results.</p><div>${btn('manage','Manage courses '+icon('arrow'))}</div></div>
    ${local?'':`<div>${btn('logout','Sign out')}</div>`}`
  root.querySelector('form').onsubmit=async ev=>{
    ev.preventDefault()
    const fields=Object.fromEntries(new FormData(ev.target))
    try {await put('settings','preferences',{...fields,size:Number(fields.size)});applyTheme();toast('Preferences saved')} catch(err){toast(err.message)}
  }
  if(!local)adminPanel(root.querySelector('#admin-panel'),admin)
  root.querySelector('#fileRestore').onchange=async ev=>{
    const file=ev.target.files[0];ev.target.value=''
    if(!file||!await confirm('Restore saved work?','Import missing records from this backup. Existing records are kept.','Restore'))return
    try{
      const {added,skipped,reasons}=await (await import('./backup.js')).importData(file)
      applyTheme();ui.rerender();toast('Restored '+added+' records. Skipped '+skipped+'. '+reasons.join(' '))
    }catch(err){toast(err.message)}
  }
}
async function sync(force=false) {
  if(refreshing||!store.session?.user)return
  refreshing=true
  try{
    const before=view==='quiz'?value('attempt',options.id):null
    const remote=await refresh()
    const expired=await checkExpired(view==='quiz'?options.id:null)
    const changed=remote||expired
    if(remote)applyTheme()
    syncStatus()
    if(view==='quiz'&&before&&remote&&before!==value('attempt',options.id)){
      close()
      await ui.rerender()
      toast('Updated this session from another browser.')
    }else if(!$('#modal').open && (force||changed)&&(!['manage','settings','practice','mock','quiz'].includes(view)||force))await ui.rerender()
    if(force)toast('Up to date')
  }catch(err){syncStatus(err.message)}
  finally{refreshing=false}
}
document.addEventListener('click',async ev=>{
  const b=ev.target.closest('[data-action]')
  if(!b||b.disabled||ev.defaultPrevented)return
  const {action:a,id}=b.dataset
  try{
    if(nav.has(a))return go(a)
    if(a==='course')return go('practice',{courseId:id})
    if(a==='menu')document.body.classList.toggle('open')
    if(a==='sync')return sync(true)
    if(a==='warm')return go('practice',{courseId:$('#quick').value,quick:true})
    if(a==='resume'||a==='result')return go(a==='resume'?'quiz':'result',{id})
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
    if(a==='backup'){await (await import('./backup.js')).exportData()}
    if(a==='restore')$('#fileRestore').click()
    if(a==='login')location.replace(new URL('.',location.href))
    if(a==='logout'){await flush();await signOut()}
  } catch(err){toast(err.message)}
})
async function main(){
  try{
    let loginError=''
    try{await prepare()}catch(err){loginError=err.message}
    await init()
    if(!store.session.user){
      const error=loginError||(location.search.includes('auth=')?'Sign-in failed. Use the GitHub account configured for this library.':'')
      return await loginScreen($('#root'),store.session.configured,error)
    }
    const account=!store.session.local&&openAccount()
    applyTheme()
    await wasm()
    installGrader(correct)
    mount_app(store.session.user.login,!!store.session.local,date(Date.now()))
    startImages()
    window.addEventListener('attemptconflict',ev=>{
      if((view==='quiz'||view==='result')&&options.id===ev.detail){
        close();go('history')
      }
    })
    window.addEventListener('prepdeck:expired',()=>{
      const el=$('#sync')
      el.dataset.action='login'
      el.textContent='Sign in again'
      el.title='Sign in to keep syncing this tab'
      toast('Your session expired. Sign in again to sync saved drafts.')
    })
    if(account)await go('settings',{admin:true})
    else await go('home')
    if(await checkExpired() && view==='home')await ui.rerender()
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()})
    window.addEventListener('online',()=>sync())
    window.addEventListener('offline',()=>syncStatus('Offline. Changes will retry when connected.'))
    setInterval(()=>{
      if(document.hidden)return
      const expired=attempts().some(a=>!a.score&&a.deadline&&a.deadline<=Date.now()&&!(view==='quiz'&&options.id===a.id))
      if(waiting()||expired||Date.now()-previous>30000){previous=Date.now();sync()}
    },3000)
  }catch(err){
    $('#root').innerHTML=`<div class="loading"><div class="panel stack"><h2>Couldn’t open the library</h2><p>${e(err.message)}</p><a href="./" class="btn primary">Try again</a></div></div>`
    console.error(err)
  }
}
main()

