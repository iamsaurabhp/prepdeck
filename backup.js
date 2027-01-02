import {request, storageScope} from './transport.js'
import {validTiming} from './engine.js'
import {store, row, flush, waiting, json, courses, originalQuestionIds} from './data.js'

// Deliberately exclude bundled course material, credentials, and other local storage.
const format='prepdeck-backup-v1'
const maxBytes=128*1024*1024
const uploadPath=/^\/api\/images\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const diagram=/^images\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/
const object=v=>v!==null && typeof v==='object' && !Array.isArray(v)
const integer=v=>Number.isSafeInteger(v)&&v>=0
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,200}$/.test(v)&&v!=='.'&&v!=='..'&&!(v in Object.prototype)
const text=v=>typeof v==='string'&&v.length>0
const check=(ok,message='This file is not a valid Prepdeck backup.')=>{if(!ok)throw new Error(message)}
const size=v=>new Blob([JSON.stringify(v)]).size
const kinds=['course','test','question','settings','profile','archive','revision','image','attempt','bookmark']
const pick=r=>({kind:r.kind,id:r.id,version:r.version,value:r.value})
const reference=(id,v)=>id+'@'+v

async function settled() {
  await flush()
  check(!waiting(),'Finish syncing your changes first.')
}

function encode(data){
  let binary=''
  for(let i=0;i<data.length;i+=8192)binary+=String.fromCharCode(...data.subarray(i,i+8192))
  return btoa(binary)
}

async function fetchImage(path){
  check(uploadPath.test(path))
  const result=await request(path,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)})
  check(result.ok,'A saved image could not be read. Sign in and retry the backup.')
  const bytes=new Uint8Array(await result.arrayBuffer())
  return {path,type:result.headers.get('Content-Type').split(';')[0],data:encode(bytes)}
}

function walk(value,images,depth=0){
  check(depth<=20)
  if(typeof value==='number')check(Number.isFinite(value))
  if(typeof value==='string'&&uploadPath.test(value))images.add(value)
  if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){
    check(!['__proto__','constructor','prototype'].includes(key))
    walk(item,images,depth+1)
  }
}

// A review refers to the revision in use when the attempt began, even if later reverted.
async function snapshot(){
  await settled()
  const current=(await json('/api/state')).records
  const need=new Map()
  for(const r of current)if(r.kind==='attempt'&&r.value){
    for(const [qid,v] of Object.entries(r.value.revisions||{})){
      check(id(qid)&&integer(v))
      if(!v)continue
      if(!need.has(qid))need.set(qid,new Set())
      need.get(qid).add(v)
    }
  }
  const records=current.filter(r=>r.value!==null||r.kind==='question'&&need.has(r.id)).map(pick)
  const history=[]
  for(const r of records)if(r.kind==='question')need.get(r.id)?.delete(r.version)
  for(const [qid,versions] of need)if(versions.size){
    const {records:old}=await json('/api/versions/question/'+qid)
    for(const version of versions){
      const match=old.find(r=>r.version===version)
      check(match?.value,'A previous question version is unavailable. Refresh and retry.')
      history.push(pick(match))
    }
  }
  const refs=new Set(),images=[]
  walk([records,history],refs)
  let bytes=size([records,history])
  for(const path of refs){
    const item=await fetchImage(path)
    bytes+=item.data.length
    check(bytes<maxBytes,'This backup exceeds the 128 MB file limit.')
    images.push(item)
  }
  return {format,exportedAt:Date.now(),records,history,images}
}

export async function exportData(){
  const data=await snapshot()
  validate(data)
  const blob=new Blob([JSON.stringify(data)],{type:'application/json'})
  check(blob.size<=maxBytes,'This backup exceeds the 128 MB file limit.')
  const link=document.createElement('a')
  link.href=URL.createObjectURL(blob)
  link.download='prepdeck-'+new Date().toISOString().replace(/[:.]/g,'-')+'.json'
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(()=>URL.revokeObjectURL(link.href),30000)
}

function blocks(list){
  check(Array.isArray(list))
  for(const b of list){
    check(object(b)&&typeof b.text==='string')
    if(b.images!==undefined)check(Array.isArray(b.images)&&b.images.every(p=>typeof p==='string'&&(uploadPath.test(p)||diagram.test(p))))
  }
}
function question(q){
  check(id(q.testId)&&typeof q.domain==='string'&&Array.isArray(q.options)&&q.options.length>=2&&q.options.length<=7)
  blocks(q.prompt);blocks(q.explanation||[])
  check(q.prompt.length>0)
  const letters=new Set()
  for(const o of q.options){
    check(object(o)&&typeof o.id==='string'&&/^[A-Z]$/.test(o.id)&&!letters.has(o.id))
    letters.add(o.id);blocks(o.body);check(o.body.length>0)
  }
  check(Array.isArray(q.key)&&q.key.length&&new Set(q.key).size===q.key.length&&q.key.every(k=>letters.has(k)))
  check((q.selectCount==null||q.selectCount===q.key.length)&&object(q.feedback||{}))
  for(const b of Object.values(q.feedback||{}))blocks(b)
}
function attempt(a){
  check(id(a.courseId)&&(!a.testId||id(a.testId))&&text(a.title)&&['practice','mock'].includes(a.mode))
  check(Array.isArray(a.ids)&&a.ids.length&&a.ids.every(id)&&new Set(a.ids).size===a.ids.length)
  const ids=new Set(a.ids)
  check(integer(a.position)&&a.position<a.ids.length&&integer(a.createdAt))
  for(const t of [a.updatedAt,a.finishedAt,a.deadline])if(t!=null)check(integer(t)&&t<8640000000000000)
  check(validTiming(a),'Invalid mock exam timing in this backup.')
  check(a.pass==null||Number.isFinite(a.pass)&&a.pass>=0&&a.pass<=100)
  for(const group of [a.flagged,a.checked])check(Array.isArray(group)&&group.every(i=>ids.has(i)))
  check(object(a.answers)&&object(a.revisions||{}))
  for(const [qid,v] of Object.entries(a.revisions||{}))check(ids.has(qid)&&integer(v)&&v>0)
  for(const [qid,picks] of Object.entries(a.answers)){
    check(ids.has(qid)&&Array.isArray(picks)&&picks.length<=7&&new Set(picks).size===picks.length&&picks.every(k=>typeof k==='string'&&/^[A-Z]$/.test(k)))
  }
  if(a.score!==null){
    const s=a.score
    check(object(s)&&[s.correct,s.wrong,s.skipped].every(integer)&&s.correct+s.wrong+s.skipped===a.ids.length&&s.total===a.ids.length)
    check(object(s.byTopic)&&object(s.outcomes)&&integer(a.finishedAt))
    for(const t of Object.values(s.byTopic))check(object(t)&&integer(t.total)&&integer(t.correct)&&t.correct<=t.total)
    for(const qid of ids)check(['correct','wrong','skipped'].includes(s.outcomes[qid]))
  }
}

function validate(data){
  check(object(data)&&data.format===format&&Array.isArray(data.records)&&Array.isArray(data.history)&&Array.isArray(data.images))
  const refs=new Set(),seen=new Set(),versions=new Map()
  for(const r of data.records.concat(data.history)){
    check(object(r)&&kinds.includes(r.kind)&&id(r.id)&&integer(r.version)&&r.version>0)
    walk(r.value,refs)
    check(size(r.value)<=1048576)
    const v=r.value
    check(object(v)||r.kind==='question'&&v===null)
    if(['course','test','question','attempt'].includes(r.kind)&&v)check(v.id===r.id)
    if(r.kind==='attempt')attempt(v)
    if(r.kind==='question'&&v)question(v)
    if(v){
      check(!('questionsFile' in v)&&!('solutionsFile' in v)&&!('tests' in v))
      for(const k of ['title','examCode','domain','instructor'])if(k in v)check(typeof v[k]==='string')
      if('hidden' in v)check(typeof v.hidden==='boolean')
    }
    if(r.kind==='course'){
      const original=store.catalog.courses.find(c=>c.id===r.id)
      check(text(v.title??original?.title)&&text(v.examCode??original?.examCode))
      if(v.minutes!=null)check(integer(v.minutes)&&v.minutes<=1440)
      if(v.pass!=null)check(integer(v.pass)&&v.pass<=100)
    }
    if(r.kind==='test'){
      const parent=store.catalog.courses.find(c=>c.tests.some(t=>t.id===r.id))
      const original=parent?.tests.find(t=>t.id===r.id)
      check(id(v.courseId)&&(!parent||parent.id===v.courseId)&&text(v.title??original?.title))
      if(v.questionCount!=null)check(integer(v.questionCount))
    }
    if(r.kind==='bookmark')check(id(v.attemptId)&&id(v.courseId))
    if(r.kind==='settings'){
      check(r.id==='preferences'&&['dark','light'].includes(v.theme))
      check(integer(v.size)&&v.size>0&&v.size<=500&&(!v.favorite||id(v.favorite)))
    }
    if(r.kind==='question'){
      const key=reference(r.id,r.version)
      check(!seen.has(key));seen.add(key)
    }
  }
  for(const r of data.records){
    const key=r.kind+'/'+r.id
    check(!versions.has(key));versions.set(key,r.version)
  }
  for(const r of data.history)check(r.kind==='question'&&r.value&&versions.get('question/'+r.id)>r.version)
  for(const item of data.images){
    check(object(item)&&refs.delete(item.path)&&typeof item.type==='string'&&/^image\/(?:png|jpeg|webp|gif)$/.test(item.type))
    check(text(item.data)&&item.data.length<=1228800&&/^[A-Za-z0-9+/]+={0,2}$/.test(item.data))
    check(btoa(atob(item.data))===item.data)
  }
  check(refs.size===0,'This backup is missing an uploaded image.')
}

async function restoreImage(item){
  const bytes=Uint8Array.from(atob(item.data),c=>c.charCodeAt(0))
  try {
    await json(item.path,{method:'PUT',headers:{'Content-Type':item.type},body:bytes})
  } catch(error) {
    if(error.status!==409)throw error
    const existing=await fetchImage(item.path)
    check(existing.data===item.data&&existing.type===item.type,'A different image already uses that ID. No existing images were replaced.')
  }
}

// Conditional creates protect rows written in another tab after the initial read.
// Replay old edits only for keys first created by this import.
async function write(r,version=0){
  const key=r.kind+'/'+r.id
  const result=await json('/api/state/'+key,{method:'PUT',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({version,value:r.value})})
  store.rows.set(key,result.record)
  return result.record
}

// A matching prefix alone is not proof of ownership. Record only acknowledged
// writes, without storing question text or changing the restored revisions.
async function restoreReceipt(chain,exportedAt){
  if(chain.length<2||!store.session?.user?.id)return null
  try{
    const key='prepdeck:restore:'+storageScope()+store.session.user.id+':'+chain[0].id
    const bytes=new TextEncoder().encode(JSON.stringify([exportedAt,chain.map(pick)]))
    const digest=encode(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
    const stamp=r=>JSON.stringify([digest,r.version,r.updatedAt])
    return {
      matches(current,known){
        try{
          return current.version>0&&current.version<chain.length&&current.version===known.length&&
            current.updatedAt===known[0].updatedAt&&
            localStorage.getItem(key)===stamp(current)&&
            known.every((v,i)=>v.version===known.length-i&&
              JSON.stringify(v.value)===JSON.stringify(chain[v.version-1].value))
        }catch{return false}
      },
      save(record){
        try{
          if(record.version===chain.length)localStorage.removeItem(key)
          else localStorage.setItem(key,stamp(record))
        }catch{ /* Without a receipt a later import must leave this row alone. */ }
      }
    }
  }catch{return null}
}

export async function importData(file){
  check(file&&file.size>0&&file.size<=maxBytes,'Choose a Prepdeck JSON backup under 128 MB.')
  let data
  try {data=JSON.parse(await file.text())}catch {throw new Error('Choose a readable Prepdeck JSON backup.')}
  validate(data)
  await settled()
  const remote=(await json('/api/state')).records
  check(!waiting(),'Finish syncing changes before importing.')
  for(const r of remote)store.rows.set(r.kind+'/'+r.id,r)
  for(const item of data.images)await restoreImage(item)
  let added=0,skipped=0
  const reasons=new Set(),mapped=new Map(),history=new Map()
  const skip=message=>{skipped++;reasons.add(message)}
  for(const r of data.history){
    if(!history.has(r.id))history.set(r.id,[])
    history.get(r.id).push(r)
  }
  const original=new Map()
  function baseIds(test){
    if(!original.has(test.id))original.set(test.id,originalQuestionIds(test))
    return original.get(test.id)
  }
  const records=data.records.sort((a,b)=>kinds.indexOf(a.kind)-kinds.indexOf(b.kind))
  for(const r of records){
    const current=row(r.kind,r.id)
    if(r.kind==='question'){
      const chain=[...(history.get(r.id)||[]),r].sort((a,b)=>a.version-b.version)
      const receipt=await restoreReceipt(chain,data.exportedAt)
      let resumeAt=0
      if(current){
        const known=(await json('/api/versions/question/'+r.id)).records
        if(!receipt?.matches(current,known)){
          for(const edit of chain){
            const match=known.find(v=>JSON.stringify(v.value)===JSON.stringify(edit.value))
            if(match?.value)mapped.set(reference(edit.id,edit.version),{version:match.version,testId:match.value.testId})
          }
          skip('An existing record was kept.');continue
        }
        resumeAt=current.version
      }
      const tests=courses(true).flatMap(c=>c.tests)
      if(chain.some(edit=>edit.value&&!tests.some(t=>t.id===edit.value.testId))){
        skip('The original test is unavailable.');continue
      }
      for(const [i,edit] of chain.entries()){
        if(i>=resumeAt){
          const saved=await write(edit,i)
          receipt?.save(saved)
        }
        if(edit.value)mapped.set(reference(edit.id,edit.version),{version:i+1,testId:edit.value.testId})
      }
    }else{
      if(current){skip('An existing record was kept.');continue}
      if(r.kind==='test'&&!courses(true).some(c=>c.id===r.value.courseId)){skip('The original course is unavailable.');continue}
      if(r.kind==='bookmark'&&!row('attempt',r.value.attemptId)?.value?.ids?.includes(r.id)){
        skip('A bookmark needs its original attempt.');continue
      }
      if(r.kind==='attempt'){
        const a=r.value
        const course=courses(true).find(c=>c.id===a.courseId)
        const tests=course?.tests.filter(t=>!a.testId||t.id===a.testId)||[]
        const permitted=new Set(tests.map(t=>t.id))
        const needsBase=a.ids.some(id=>!a.revisions?.[id])
        const base=needsBase?await Promise.all(tests.map(baseIds)):[]
        let complete=true
        for(const qid of a.ids){
          if(!a.revisions?.[qid]){
            if(!base.some(set=>set.has(qid)))complete=false
            continue
          }
          const ref=mapped.get(reference(qid,a.revisions[qid]))
          if(!ref||!permitted.has(ref.testId)){complete=false;break}
          a.revisions[qid]=ref.version
        }
        if(!complete){skip('An attempt needs a missing course, question or edit.');continue}
      }
      await write(r)
    }
    added++
  }
  return {added,skipped,reasons:[...reasons]}
}
