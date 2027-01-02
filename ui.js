const shapes={
  home:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  book:'M12 6q-5-4-10-1v14q6-3 10 1 4-4 10-1V5q-5-3-10 1v14',
  target:'M21 12a9 9 0 1 1-9-9 M17 12a5 5 0 1 1-5-5 M12 12l9-9M17 3v4h4',
  mock:'M9 5H5v16h14V5h-4M9 3h6v4H9z M9 12h6 M9 16h4',
  history:'M3 11a9 9 0 1 1 2.4 7 M3 5v6h6 M12 7v6l3 2',
  bookmark:'M6 3h12a1 1 0 0 1 1 1v17l-7-5-7 5V4a1 1 0 0 1 1-1Z',
  chart:'M4 4v16h16M8 15v-4m5 4V6m5 9V9',
  manage:'M3 7l9-4 9 4-9 4-9-4ZM3 12l9 4 9-4 M3 17l9 4 9-4',
  settings:'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h6m4 0h8 M7 4h4v4H7zM14 10h4v4h-4zM9 16h4v4H9z',
  arrow:'M4 12h16M14 6l6 6-6 6', back:'M20 12H4m6-6-6 6 6 6',chevron:'M9 6l6 6-6 6',
  check:'m5 12 5 5L20 6',close:'M6 6l12 12M18 6 6 18', plus:'M12 5v14M5 12h14',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  edit:'m4 16 12-12a2 2 0 0 1 4 4L8 20l-5 1z M14 6l4 4',
  trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  image:'M3 4h18v16H3zM3 16l5-5 4 4 3-3 6 6M17 8h.1',
  pause:'M8 5v14M16 5v14', play:'M6 4v16l14-8z', menu:'M4 6h16M4 12h16M4 18h16',
  spark:'m13 2-9 12h7l-1 8 10-12h-8z',
  cal:'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4M8 14h1m4 0h1m-6 3h1',
  flag:'M5 21V4q4-2 8 0t7 0v10q-4 2-8 0t-7 0',
  sync:'M3 11a9 9 0 0 1 16-5l2 3m0-6v6h-6M21 13a9 9 0 0 1-16 5l-2-3m0 6v-6h6',
  expand:'M8 4H4v4M16 4h4v4M20 16v4h-4M4 16v4h4',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  layers:'M3 5h18v12H3zM6 21h12M9 9h6m-6 4h4',
  db:'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0'
}
export function icon(k) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${shapes[k]||shapes.book}"/></svg>`
}
export const e=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])
export const button=(action,txt,classes='',id='',attrs='')=>`<button type="button" class="btn ${classes}" data-action="${action}" data-id="${e(id)}" ${attrs}>${txt}</button>`
export const date=(ts,full=false)=>new Date(ts).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',...(full?{hour:'numeric',minute:'2-digit'}:{})})
export const n=num=>num.toLocaleString('en-US')
export const clock=ms=>{
  const s=Math.max(0,Math.ceil(ms/1000))
  return [s>=3600?Math.floor(s/3600):null,Math.floor(s/60)%60,s%60].filter(x=>x!==null).map(x=>String(x).padStart(2,'0')).join(':')
}
export function busyButton(button, text) {
  if (!button) return () => {}
  const disabled = button.disabled
  const label = button.textContent
  const nodes = Array.from(button.childNodes || [])
  const previous = button.getAttribute?.('aria-busy')
  button.disabled = true
  button.setAttribute?.('aria-busy', 'true')
  if (text) button.textContent = text
  return () => {
    if (previous == null) button.removeAttribute?.('aria-busy')
    else button.setAttribute?.('aria-busy', previous)
    button.disabled = disabled
    if (text && nodes.length && button.replaceChildren) button.replaceChildren(...nodes)
    else if (text) button.textContent = label
  }
}
export const inlineLoading = text =>
  `<span class="wait-inline" role="status"><i class="wait-spinner" aria-hidden="true"></i>${e(text)}</span>`

// The same placeholders work in a full view or in a single slow panel.
const waitingViews = {
  home: ['Opening your dashboard', 'list'],
  practice: ['Preparing practice', 'question'],
  mock: ['Preparing your mock exam', 'question'],
  quiz: ['Getting your questions ready', 'question'],
  result: ['Preparing your results', 'scores'],
  chart: ['Preparing your analytics', 'scores'],
  history: ['Finding your attempts', 'list'],
  bookmark: ['Finding your bookmarks', 'list'],
  students: ['Loading users', 'list'],
  manage: ['Opening course manager', 'list'],
  settings: ['Opening your settings', 'list'],
  coverage: ['Checking course coverage', 'coverage']
}
export function loadingView(page) {
  const [label, layout] = waitingViews[page] || waitingViews.home
  const row = '<div class="wait-row"><i></i><div><i></i><i></i></div><i></i></div>'
  const ring = '<div class="wait-ring"></div>'
  const shapes = layout === 'scores'
    ? `<div class="wait-plot">${'<i></i>'.repeat(6)}</div>${ring}`
    : layout === 'coverage' ? ring + row.repeat(2) : row.repeat(layout === 'question' ? 4 : 3)
  return `<section class="panel wait-view wait-${layout}">
    <div class="wait-title" role="status">
      <span class="wait-mark" aria-hidden="true"><img src="./mark.svg" alt="" width="44" height="44"></span>
      <span>${label}</span><span class="wait-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    </div>
    <div class="wait-preview" aria-hidden="true">${shapes}</div>
  </section>`
}
export const modal=html=>{
  const d=document.querySelector('#modal')
  d.removeAttribute?.('aria-labelledby')
  d.innerHTML=html
  if(!d.open)d.showModal()
  d.scrollTop=0
  return d
}
export const close=()=>document.querySelector('#modal').close()
export function confirm(title,body,buttonText='Confirm') {
  return new Promise(resolve=>{
    const d=modal(`<form method="dialog" class="stack confirm"><h2 id="confirm-title">${e(title)}</h2><p>${e(body)}</p><div class="actions end"><button class="btn" value="cancel">Cancel</button><button class="btn primary" value="ok">${e(buttonText)}</button></div></form>`)
    d.setAttribute?.('aria-labelledby','confirm-title')
    d.returnValue=''
    d.addEventListener('close',()=>resolve(d.returnValue==='ok'),{once:true})
  })
}
let timer, pageNotice
export function dismissPageNotice() {
  if (!pageNotice) return
  clearTimeout(timer)
  pageNotice.classList.remove('visible')
  pageNotice.textContent=''
  pageNotice=null
}
export function toast(text, pageOnly=false) {
  const out=document.querySelector('#toast')
  pageNotice=pageOnly ? out : null
  out.textContent=text;out.classList.add('visible')
  clearTimeout(timer);timer=setTimeout(()=>out.classList.remove('visible'),4800)
}
export const shortName=c=>c.title.replace(/^AWS (Certified )?/,'').replace(/^Claude Certified /,'Claude ')
export function badge(c) {
  let word='aws',cl='aws'
  if(c.examCode.startsWith('CC')) {cl='claude';word='✳'}
  else if(c.examCode==='KCNA'){cl='kube';word='☸'}
  else if(!c.title.includes('AWS')) {cl='custom';word=icon('book')}
  return `<span class="badge ${cl}" aria-hidden="true">${word}</span>`
}
export const courseOptions=(cs,id)=>cs.map(c=>`<option value="${e(c.id)}" ${c.id===id?'selected':''}>${e(c.examCode)} · ${e(shortName(c))}${c.instructor?' — '+e(c.instructor):''}</option>`).join('')

