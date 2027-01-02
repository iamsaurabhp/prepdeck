// Pure grading and study rules shared by the browser and the test suite.
let wasmGrade
export function installGrader(graded){wasmGrade=graded}
export function grade(q, picks = []) {
  if (!picks.length) return 'skipped'
  if(wasmGrade)return wasmGrade(q.key.join(''),picks.join(''))?'correct':'wrong'
  const s = new Set(picks)
  return s.size === picks.length && s.size === q.key.length &&
    q.key.every(k => s.has(k)) ? 'correct' : 'wrong'
}
export function score(questions, answers) {
  const result = { correct:0, wrong:0, skipped:0, total:questions.length, byTopic:{}, outcomes:{} }
  for(const q of questions) {
    const state = grade(q, answers[q.id])
    result[state]++
    result.outcomes[q.id] = state
    const key = q.domain || 'Uncategorized'
    if(!Object.hasOwn(result.byTopic,key)) Object.defineProperty(result.byTopic,key,{
      value:{correct:0,total:0},enumerable:true
    })
    const row = result.byTopic[key]
    row.total++
    if(state==='correct') row.correct++
  }
  return result
}
export function shuffle(list, random=Math.random) {
  const out = list.slice()
  for(let i=out.length-1;i>0;i--) {
    const j=Math.floor(random()*(i+1))
    ;[out[i],out[j]]=[out[j],out[i]]
  }
  return out
}
export const pct = (num, total) => total ? Math.round(100*num/total) : 0
export function summarize(list) {
  const rows = new Map()
  for (const a of list) {
    if (!a.score) continue
    for (const [domain, b] of Object.entries(a.score.byTopic||{})) {
      const old = rows.get(domain)||{domain,total:0,correct:0}
      old.total+=b.total; old.correct+=b.correct
      rows.set(domain,old)
    }
  }
  return [...rows.values()].sort((a,b)=>(a.correct/a.total-b.correct/b.total)||b.total-a.total)
}
export function reviewMap(attempts) {
  const review=new Map()
  for(const a of [...attempts].filter(a=>a.score).sort((a,b)=>a.finishedAt-b.finishedAt)){
    for(const [id,outcome] of Object.entries(a.score.outcomes||{})){
      const prev=review.get(id)
      if(outcome==='skipped') continue
      const streak = outcome==='correct' ? (prev?.streak||0)+1 : 0
      const interval = [1,3,7,14,30][Math.min(streak,4)]
      review.set(id,{streak, outcome, due:a.imported?Infinity:a.finishedAt+interval*86400000})
    }
  }
  return review
}
export function mergeQuestion(q,s) {
  return {...q,key:s.correctOptionIds, explanation:s.explanation, feedback:s.optionFeedback||{}}
}
export function newAttempt({mode,title,courseId,examCode,testId=null,minutes,pass,questions,timing},now=Date.now()) {
  const attempt={id:crypto.randomUUID(),mode,title,courseId,examCode,testId,pass,
    createdAt:now,finishedAt:null,deadline:minutes>0?now+minutes*60000:null,
    ids:questions.map(q=>q.id),revisions:Object.fromEntries(questions.filter(q=>q.version).map(q=>[q.id,q.version])),
    position:0,answers:{},checked:[],flagged:[],score:null}
  const overtime=timing?.overtime===true, canPause=timing?.canPause===true
  if(mode==='mock'&&minutes>0&&(overtime||canPause)){
    attempt.timing={overtime,canPause,pausedMs:0,pausedAt:null}
  }
  return attempt
}

// Keep the original deadline immutable. Capture only pause transitions so a
// suspended tab, reload or second device can reconstruct the same active time.
export function timingState(a,now=Date.now()) {
  const timed=a.deadline!=null, t=a.timing
  const done=a.finishedAt!=null||!!a.score
  const paused=!done&&t?.pausedAt!=null
  const pauseMs=(t?.pausedMs??0)+(paused?Math.max(0,now-t.pausedAt):0)
  const limit=timed?Math.max(0,a.deadline-a.createdAt):0
  const active=Math.max(0,(paused?t.pausedAt:a.finishedAt??now)-a.createdAt-(t?.pausedMs??0))
  const elapsed=timed&&!t?.overtime?Math.min(active,limit):active
  const remaining=Math.max(0,limit-elapsed)
  const extra=timed&&t?.overtime?Math.max(0,elapsed-limit):0
  const expired=timed&&!done&&!paused&&!t?.overtime&&now>=a.deadline+pauseMs
  return {elapsed,remaining,extra,limit,paused,pauseMs,expired}
}

export function pauseAttempt(a,now=Date.now()) {
  const t=a.timing
  if(!t?.canPause||a.score||a.finishedAt!=null||t.pausedAt!=null||timingState(a,now).expired)return false
  t.pausedAt=Math.max(now,a.createdAt+t.pausedMs)
  return true
}

export function resumeAttempt(a,now=Date.now()) {
  const t=a.timing
  if(!t?.canPause||a.score||a.finishedAt!=null||t.pausedAt==null)return false
  t.pausedMs+=Math.max(0,now-t.pausedAt)
  t.pausedAt=null
  return true
}

const validMs=n=>Number.isSafeInteger(n)&&n>=0&&n<=8640000000000000
export function validTiming(a) {
  if(!Object.hasOwn(a,'timing'))return true
  const t=a.timing
  if(!t||typeof t!=='object'||Array.isArray(t)||Object.keys(t).length!==4||
    typeof t.overtime!=='boolean'||typeof t.canPause!=='boolean'||(!t.overtime&&!t.canPause)||
    a.mode!=='mock'||!validMs(a.createdAt)||!validMs(a.deadline)||a.deadline<=a.createdAt||
    !validMs(t.pausedMs)||(!t.canPause&&t.pausedMs!==0))return false
  const firstActive=a.createdAt+t.pausedMs
  if(!validMs(firstActive)||!validMs(a.deadline+t.pausedMs))return false
  if(a.updatedAt!=null&&(!validMs(a.updatedAt)||firstActive>a.updatedAt))return false
  if(t.pausedAt!==null){
    return t.canPause&&!a.score&&a.finishedAt==null&&validMs(t.pausedAt)&&t.pausedAt>=firstActive&&
      (a.updatedAt==null||t.pausedAt<=a.updatedAt)&&(t.overtime||t.pausedAt<a.deadline+t.pausedMs)
  }
  if(a.finishedAt==null)return !a.score
  return validMs(a.finishedAt)&&a.finishedAt>=firstActive&&
    (a.updatedAt==null||a.finishedAt<=a.updatedAt)&&(t.overtime||a.finishedAt<=a.deadline+t.pausedMs)
}

