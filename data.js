import {request,split,storageScope} from './transport.js'
import {mergeQuestion,timingState} from './engine.js'
import {capabilities} from './roles.js'
export const store={ session:null, catalog:null, rows:new Map(), tests:new Map(), loading:new Map() }
export const currentAccess=()=>capabilities(store.session)
export function canStudy(id) {
  if(!id)return false
  const {editCourses,invited}=currentAccess()
  return editCourses || (invited && !!store.catalog?.courses.some(c=>c.id===id))
}
const cacheLimit=12
const sourceRequests=new Map(), testRequests=new Map()
const pending=new Map()
// Optimistic writes replace the visible row. Keep one acknowledged snapshot
// per pending key so a permanent rejection can restore the saved version.
const acknowledged=new Map()
let chain=Promise.resolve(), change=()=>{}, prefix=''
export const whenChanged=cb=>change=cb
export function all(kind) {
  const matches=[]
  for(const record of store.rows.values()){
    if(record.kind===kind&&record.value!==null)matches.push(record)
  }
  return matches
}
export const row=(kind,id)=>store.rows.get(kind+'/'+id)
export const value=(kind,id)=>row(kind,id)?.value
// Background expiry checks run every few seconds. Skip sorting or copying
// completed history, and stop on the first match when only polling.
export function* expiredAttempts(except,now=Date.now()) {
  for(const {kind,value:a} of store.rows.values()){
    if(kind!=='attempt'||!a?.deadline||a.score||a.id===except)continue
    if(timingState(a,now).expired&&canStudy(a.courseId))yield a
  }
}
export const attempts=()=>all('attempt').map(r=>r.value).sort((a,b)=>b.updatedAt-a.updatedAt)
export const waiting=()=>pending.size>0
let stateTag='',conflictPrefix=''
const conflicts=new Map()
let closing=false, closed=false
const ended=()=>new Error('Your session has ended. Sign in again to continue.')
async function readState(conditional=false) {
  const headers=conditional&&stateTag?{'If-None-Match':stateTag}:{}
  const res=await request('/api/state',{cache:'no-store',headers,signal:AbortSignal.timeout(18000)})
  if(res.status===304&&headers['If-None-Match'])return null
  const body=await decode(res,'/api/state')
  if(!Array.isArray(body.records))throw new Error('Invalid history response.')
  return {records:body.records,tag:res.headers.get('ETag')||''}
}
export async function json(path, init={}) {
  if(closed)throw ended()
  const res=await request(path,{cache:'no-store',signal:AbortSignal.timeout(18000),...init})
  if(closed)throw ended()
  return decode(res,path)
}
async function decode(res,path) {
  if(res.status===401 && !path.endsWith('session')) throw new Error('Reload to sign in again. Unsynced changes will retry after sign-in.')
  const result=await res.json().catch(()=>null)
  if(!res.ok) {
    const err=new Error(result?.error||'Request failed ('+res.status+')')
    err.status=res.status; err.record=result?.record
    throw err
  }
  if(!result)throw new Error('Unexpected response. Refresh the page.')
  return result
}
function restorePending() {
  const items=[]
  for(let i=0;i<localStorage.length;i++) {
    const k=localStorage.key(i)
    if(!k?.startsWith(prefix))continue
    try{
      const r=JSON.parse(localStorage.getItem(k))
      if(r && k===prefix+r.kind+'/'+r.id && /^[a-zA-Z0-9_.:-]{1,200}$/.test(r.id) &&
        /^[a-z]+$/.test(r.kind) && Number.isSafeInteger(r.version))items.push(r)
    }catch{change('An incomplete browser draft was skipped. Saved records are unaffected.')}
  }
  const {invited,editCourses}=currentAccess()
  for(const r of items) {
    if(invited){
      const edit=['course','test','question'].includes(r.kind)||(r.kind==='profile'&&r.id==='course-order')
      if(!['attempt','settings','bookmark'].includes(r.kind)&&!(editCourses&&edit))continue
      // Draft recovery uses the saved assignment, even for archived courses.
      if(r.kind==='attempt'&&!editCourses&&!store.session.user.courseIds.includes(r.value?.courseId))continue
    }
    const key=r.kind+'/'+r.id, server=store.rows.get(key)
    if(server && JSON.stringify(server.value)===JSON.stringify(r.value)) {
      localStorage.removeItem(prefix+key)
      continue
    }
    acknowledged.set(key,server)
    pending.set(key,r); store.rows.set(key,r)
  }
}
export async function init(onAuthenticated) {
  const response=await request('/api/session',{cache:'no-store',signal:AbortSignal.timeout(18000)})
  const session=await decode(response,'/api/session')
  if(closing)return
  store.session=session
  if (!store.session.user) return
  const scope=storageScope()+store.session.user.id+':'
  prefix='prepdeck:pending:'+scope
  conflictPrefix='prepdeck:conflicts:'+scope
  // Start the signed-in UI alongside the two independent data requests.
  const deadline=Number(response.headers.get('X-Prepdeck-Session-Expires'))
  const ready=onAuthenticated?.(Number.isSafeInteger(deadline)&&deadline>0 ? deadline : 0)
  if(closing)return
  const [cat,state]=await Promise.all([json('/bank/catalog.json'),readState(),ready])
  if(closing)return
  store.catalog=cat
  if(currentAccess().invited){
    for(const r of cat.sharedRecords||[])if(r.kind==='question')store.rows.set('question/'+r.id,r)
  }
  for(const r of state.records) store.rows.set(r.kind+'/'+r.id,r)
  stateTag=state.tag
  try{restorePending();await flush()} catch(err){change(err.message)}
}
export async function refresh() {
  await flush()
  if(closing)return false
  const data=await readState(true)
  if(closing||!data)return false
  let changed=false
  for(const r of data.records) {
    const k=r.kind+'/'+r.id
    if(pending.has(k)){
      // The response tag covers this row too. Retain the remote version as
      // a rollback point, without rebasing or replacing the in-flight edit.
      if((acknowledged.get(k)?.version||0)<r.version)acknowledged.set(k,r)
    }else if((store.rows.get(k)?.version||0)<r.version) {
      store.rows.set(k,r);changed=true
    }
  }
  stateTag=data.tag
  return changed
}
// Writes are staged on this device at event time, then committed in order.
// A second browser cannot silently replace an attempt being edited here.
function stage(r) {
  const key=r.kind+'/'+r.id
  if(!pending.has(key))acknowledged.set(key,store.rows.get(key))
  try{localStorage.setItem(prefix+key,JSON.stringify(r))}
  catch {change('Browser storage is full. Keep this page open until synced.')}
  pending.set(key,r)
  if(!closing)store.rows.set(key,r)
}
// Keep rejected edits separate. They must never be replayed against a newer version.
function keepConflict(r) {
  conflicts.set(r.operation,r)
  try{localStorage.setItem(conflictPrefix+r.operation,JSON.stringify(r));return true}
  catch{return false}
}
export function conflictDrafts(){
  try{
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i)
      if(!conflictPrefix||!key?.startsWith(conflictPrefix))continue
      const r=JSON.parse(localStorage.getItem(key))
      if(r?.operation&&key===conflictPrefix+r.operation)conflicts.set(r.operation,r)
    }
  }catch{ /* Current-tab drafts remain available if storage is disabled. */ }
  return [...conflicts.values()]
}
function clearDraft(key,r) {
  try{
    const cached=JSON.parse(localStorage.getItem(prefix+key)||'null')
    if(cached?.operation===r.operation)localStorage.removeItem(prefix+key)
  }catch{ /* A successful server commit is authoritative. */ }
}
function rejected(key,r) {
  if(pending.get(key)!==r)return
  const saved=acknowledged.get(key)
  const durable=keepConflict(r)
  if(saved)store.rows.set(key,saved)
  else store.rows.delete(key)
  acknowledged.delete(key)
  pending.delete(key)
  if(durable)clearDraft(key,r)
  if(r.kind==='attempt')window.dispatchEvent(new CustomEvent('attemptconflict',{detail:r.id}))
}
async function drain(only) {
  if(closed||!pending.size)return
  change()
  for(const [key,r] of only?[[only,pending.get(only)]]:[...pending]) {
    if(!r||pending.get(key)!==r)continue
    let result
    try {
      const body=JSON.stringify({value:r.value,version:r.version})
      // A small last answer or pause can finish uploading after a mobile tab closes.
      // The account-scoped draft is retained until the server acknowledges the write.
      const keepalive=r.kind==='attempt'&&body.length<48000&&new TextEncoder().encode(body).length<48000
      result=await json('/api/state/'+key,{method:'PUT',headers:{'Content-Type':'application/json'},body,keepalive})
    } catch(err) {
      if(closing)throw err
      // Retrying unchanged validation failures on every heartbeat would
      // stall sync. Preserve a draft and leave network/5xx retries queued.
      if([400,403,413,415,422].includes(err.status))rejected(key,r)
      if(err.status!==409||!err.record) {change(err.message);throw err}
      if(JSON.stringify(err.record.value)===JSON.stringify(r.value)) result={record:err.record}
      else {
        const newest=pending.get(key)
        const duplicateFinish=r.kind==='attempt' && newest?.value?.score && err.record.value?.score &&
          JSON.stringify(newest.value.answers)===JSON.stringify(err.record.value.answers) &&
          JSON.stringify(newest.value.flagged)===JSON.stringify(err.record.value.flagged)
        const recover=r.kind==='attempt' && newest?.value && !duplicateFinish
        if(recover) {
          const id=crypto.randomUUID()
          stage({...newest,id,version:0,value:{...newest.value,id,title:newest.value.title+' (recovered)'}})
        }
        const durable=r.kind==='attempt'||keepConflict(newest)
        store.rows.set(key,err.record);pending.delete(key);acknowledged.delete(key)
        if(durable)clearDraft(key,newest)
        if(r.kind==='attempt'){
          window.dispatchEvent(new CustomEvent('attemptconflict',{detail:r.id}))
          if(recover)queueMicrotask(()=>flush().catch(()=>{}))
        }
        if(duplicateFinish)continue
        const message=r.kind==='attempt'?'Another browser updated this attempt. Both copies are in History.':'Another browser edited this record. Download your draft from Settings before leaving.'
        change(message)
        throw new Error(message)
      }
    }
    if(closed)return
    if(pending.get(key)===r) {
      pending.delete(key)
      acknowledged.delete(key)
      if(!closing)store.rows.set(key,result.record)
      clearDraft(key,r)
    } else if(pending.has(key)) {
      if(!closing)acknowledged.set(key,result.record)
      stage({...pending.get(key),version:result.record.version})
    }
  }
  change()
}
function enqueue(key) {
  chain=chain.catch(()=>{}).then(()=>drain(key))
  return chain
}
export function flush(){return enqueue()}
// Each write already has an account-scoped browser draft. Allow the current
// account one bounded final save, without letting a failed sync block logout.
export async function closeStudy(save=false) {
  if(closing)return
  closing=true
  change=()=>{}
  store.session=null
  store.catalog=null
  for(const map of [store.rows,store.loading,store.tests,sourceRequests,testRequests,conflicts,acknowledged])map.clear()
  let timer
  try {
    if(save&&pending.size)await Promise.race([
      flush(),
      new Promise(resolve=>{timer=setTimeout(resolve,1500)})
    ])
  } catch { /* Unacknowledged drafts are retained for the same account. */ }
  finally {
    clearTimeout(timer)
    closed=true
    pending.clear()
    prefix=conflictPrefix=stateTag=''
  }
}
export function put(kind,id,data) {
  if(closing)return Promise.reject(ended())
  if(!/^[a-zA-Z0-9._:-]{1,200}$/.test(id))throw new Error('Invalid record ID')
  stage({kind,id,value:structuredClone(data),version:row(kind,id)?.version||0,
    updatedAt:Date.now(),operation:crypto.randomUUID()})
  // A rejected edit must report to its own caller, never to the next form.
  return enqueue(kind+'/'+id)
}
export function courses(includeArchived=false) {
  const list=new Map(store.catalog.courses.map(c=>[c.id,{...c,tests:c.tests.map(t=>({...t,courseId:c.id}))}]))
  for(const {value:c} of all('course')){
    const old=list.get(c.id)
    list.set(c.id,{...old,...c,tests:old?.tests||[]})
  }
  for(const {value:t} of all('test')){
    const course=list.get(t.courseId)
    if(!course)continue
    const idx=course.tests.findIndex(x=>x.id===t.id)
    if(idx===-1)course.tests.push({...t})
    else course.tests[idx]={...course.tests[idx],...t}
  }
  const adjustments=new Map()
  for(const {kind,value:q} of store.rows.values()){
    if(kind!=='question'||!q)continue
    // A hidden addition was never in the original count, so its two changes cancel.
    const delta=(q.added?1:0)-(q.hidden?1:0)
    if(delta)adjustments.set(q.testId,(adjustments.get(q.testId)||0)+delta)
  }
  for(const c of list.values()) {
    for(const t of c.tests) {
      t.questionCount=(t.questionsFile?t.questionCount:0)+(adjustments.get(t.id)||0)
    }
    if(!includeArchived)c.tests=c.tests.filter(t=>!t.hidden)
  }
  const order=value('profile','course-order')?.ids
  const visible=[...list.values()].filter(c=>includeArchived||!c.hidden)
  if(Array.isArray(order)){
    const rank=new Map(order.map((v,i)=>[v,i]))
    visible.sort((a,b)=>(rank.get(a.id)??Infinity)-(rank.get(b.id)??Infinity))
  }
  return visible
}
// Keep in-flight requests separate so reading a large course cannot evict a
// download another view is waiting for. Only completed downloads count toward LRU.
function loadOnce(cache,requests,key,load) {
  if(closing)return Promise.reject(ended())
  if(cache.has(key)){
    const data=cache.get(key)
    cache.delete(key)
    cache.set(key,data)
    return data
  }
  if(!requests.has(key)){
    const task=load().then(data=>{
      if(closing)throw ended()
      cache.set(key,data)
      if(cache.size>cacheLimit)cache.delete(cache.keys().next().value)
      return data
    }).finally(()=>requests.delete(key))
    requests.set(key,task)
  }
  return requests.get(key)
}
function questionSource(t) {
  if(!t.questionsFile)return []
  return loadOnce(store.tests,sourceRequests,t.questionsFile,async()=>{
    const {questions}=await json('/bank/'+t.questionsFile)
    if(!Array.isArray(questions))throw new Error('Invalid question file.')
    return questions
  })
}
export async function originalQuestionIds(t) {
  return new Set((await questionSource(t)).map(q=>q.id))
}
function base(t) {
  if(!t.questionsFile)return []
  return loadOnce(store.loading,testRequests,t.id,async()=>{
    const [qs,sols]=await Promise.all([questionSource(t),json('/bank/'+t.solutionsFile)])
    const keys=new Map(sols.solutions.map(s=>[s.questionId,s]))
    return qs.map(q=>({...mergeQuestion(q,keys.get(q.id)),testId:t.id,version:0}))
  })
}
function applyEdits(t,source,includeHidden=false) {
  const byId=new Map(source.map(q=>[q.id,q]))
  for(const r of all('question'))if(r.value.testId===t.id)byId.set(r.id,{...r.value,version:r.version})
  return [...byId.values()].filter(q=>includeHidden||!q.hidden)
}
export async function questions(t, includeHidden=false, original=false) {
  const source=await base(t)
  return original?source:applyEdits(t,source,includeHidden)
}
async function collectCourse(course,load) {
  const batches=await Promise.all(course.tests.map(t=>load(t)))
  const seen=new Set()
  return batches.flat().filter(q=>{
    const key=q.version?q.id:q.contentId||q.id
    if(seen.has(key))return false
    seen.add(key);return true
  })
}
export function coursePool(course) {
  return collectCourse(course,questions)
}
// Analytics needs the same active questions as practice, without solutions.
// Reapply edits on every visit, including for tests created by the user.
export async function courseIndex(course) {
  const pool=await collectCourse(course,async t=>applyEdits(t,await questionSource(t)))
  return pool.map(({id,contentId,domain})=>({id,contentId,domain}))
}
export async function loadAttempt(a) {
  const course=courses(true).find(c=>c.id===a.courseId)
  if(!course)throw new Error('This attempt needs its original course.')
  // A pinned revision already contains its questions, choices and solution.
  // Do not let an unrelated bank download prevent reviewing those attempts.
  const needed=new Set(a.ids.filter(id=>!a.revisions?.[id]))
  const map=new Map()
  if(needed.size){
    const tests=course.tests.filter(t=>!a.testId||t.id===a.testId)
    const batches=await Promise.all(tests.map(t=>base(t)))
    for(const batch of batches)for(const q of batch)if(needed.has(q.id))map.set(q.id,q)
  }
  return Promise.all(a.ids.map(async id=>{
    const version=a.revisions?.[id]
    let q=map.get(id)
    if(version) {
      const latest=row('question',id)
      if(latest?.version===version&&!latest.operation)q=latest.value
      else q=(await json('/api/versions/question/'+id)).records.find(r=>r.version===version)?.value
    }
    if(!q)throw new Error('A question version is missing from this study bank.')
    return q
  }))
}
export const imageUrl=path=>{
  if(/^images\/[a-f0-9]{64}\.(?:jpg|png|gif|webp)$/.test(path))return '/bank/'+path
  if(/^\/api\/images\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(path))return path
  throw new Error('Unrecognized image path')
}

// Only paths accepted by imageUrl may enter this HTML attribute. A split
// deployment cannot give an <img> a bearer, so defer its request until visible.
export function imageSource(path) {
  const url=imageUrl(path)
  return split() ? 'data-private-image="'+url+'"' : 'src="'+url+'"'
}

let imagesStarted=false
export function startImages() {
  if (!split() || imagesStarted) return
  imagesStarted=true
  const selector='img[data-private-image]'
  const cache=new Map(), pending=new Map(), queue=new Set(), tracked=new Map()
  let bytes=0, active=0, expired=false
  const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries) {
      if(!isIntersecting || !tracked.has(target))continue
      observer.unobserve(target)
      queue.add(target)
    }
    pump()
  }, {rootMargin:'320px'})

  // Cache the bytes, not an object URL. Each image owns a URL for its DOM
  // lifetime, so closing a zoom dialog cannot invalidate a visible thumbnail.
  function fetchBlob(path) {
    if(cache.has(path)){
      const blob=cache.get(path)
      cache.delete(path); cache.set(path,blob)
      return blob
    }
    if(!pending.has(path)){
      const job=request(path,{signal:AbortSignal.timeout(20000)}).then(async response=>{
        if(response.status===401)expire()
        if(!response.ok || expired) throw new Error('Diagram unavailable')
        const blob=await response.blob()
        if(expired || !blob.size || !/^image\/(?:png|jpeg|gif|webp)$/i.test(blob.type)){
          throw new Error('Unexpected image response')
        }
        cache.set(path,blob); bytes+=blob.size
        while(cache.size>20 || bytes>16*1024*1024){
          const oldest=cache.keys().next().value
          bytes-=cache.get(oldest).size
          cache.delete(oldest)
        }
        return blob
      }).finally(()=>pending.delete(path))
      pending.set(path,job)
    }
    return pending.get(path)
  }
  function release(img) {
    delete img.dataset.waiting
    const entry=tracked.get(img)
    if(!entry)return
    observer?.unobserve(img)
    queue.delete(img)
    tracked.delete(img)
    img.onerror=null
    if(entry.url)URL.revokeObjectURL(entry.url)
    img.removeAttribute('src')
  }
  function fail(img) {
    release(img)
    img.alt=expired?'Sign in again to view this diagram.':'Diagram unavailable. Reopen the question to retry.'
  }
  function expire() {
    if(expired)return
    expired=true
    cache.clear();bytes=0
    for(const img of tracked.keys())fail(img)
  }
  async function load(img) {
    const entry=tracked.get(img)
    if(!entry || !img.isConnected)return
    try {
      const blob=await fetchBlob(entry.path)
      if(tracked.get(img)!==entry || !img.isConnected || expired)return
      entry.url=URL.createObjectURL(blob)
      img.onerror=()=>fail(img)
      img.src=entry.url
      delete img.dataset.waiting
    }catch{
      if(tracked.get(img)===entry)fail(img)
    }
  }
  function pump() {
    while(active<4 && queue.size) {
      const img=queue.values().next().value
      queue.delete(img)
      active++
      load(img).finally(()=>{ active--;pump() })
    }
  }
  function watch(img) {
    if(!img.isConnected || tracked.has(img))return
    if(expired)return fail(img)
    const path=img.dataset.privateImage
    try { imageUrl(path.startsWith('/bank/')?path.slice(6):path) }
    catch { return fail(img) }
    img.dataset.waiting='true'
    tracked.set(img,{path})
    if(observer)observer.observe(img)
    else {queue.add(img);pump()}
  }
  function visit(node,fn) {
    if(node.matches?.(selector))fn(node)
    node.querySelectorAll?.(selector).forEach(fn)
  }
  new MutationObserver(changes=>{
    for(const change of changes) {
      for(const node of change.removedNodes)visit(node,release)
      for(const node of change.addedNodes)visit(node,watch)
    }
  }).observe(document.body,{subtree:true,childList:true})
  window.addEventListener('prepdeck:expired',expire)
  window.addEventListener('prepdeck:locked',expire)
  window.addEventListener('pagehide',event=>{if(!event.persisted)expire()})
  visit(document.body,watch)
}
export async function upload(file) {
  const id=crypto.randomUUID()
  if(file.size>900000)throw new Error('Please choose an image under 900 KB.')
  await json('/api/images/'+id,{method:'PUT',headers:{'Content-Type':file.type},body:file})
  return '/api/images/'+id
}

