import { attempts, courses, courseIndex, store } from './data.js'
import { pct, reviewMap, summarize, timingState, validTiming } from './engine.js'
import { clock, loadingView } from './ui.js'

let selectedCourse = ''
const number = n => Number(n).toLocaleString('en-US')
const date = new Intl.DateTimeFormat('en-US', {month:'short', day:'numeric', year:'numeric'})
const when = a => a.imported ? 'Imported review' : date.format(a.finishedAt)
const type = a => a.mode === 'practice' ? 'Practice' : 'Mock exam'
const percent = (n, d) => d ? pct(n, d) + '%' : '—'
const rate = a => percent(a.score.correct, a.score.total)

function sessionTime(a) {
  if (a.imported || !Number.isSafeInteger(a.createdAt) || a.createdAt <= 0 ||
      !Number.isSafeInteger(a.finishedAt) || a.finishedAt < a.createdAt || !validTiming(a)) return ''
  if (!a.timing) return ' · ' + clock(a.finishedAt - a.createdAt)
  const {elapsed, extra, pauseMs} = timingState(a)
  const parts = ['Active&nbsp;' + clock(elapsed)]
  if (extra > 0) parts.push('Overtime&nbsp;' + clock(extra))
  if (pauseMs > 0) parts.push('Paused&nbsp;' + clock(pauseMs))
  return '<br>' + parts.join(' · ')
}

function scoresCard(done, {e, icon}) {
  // Keep the most recent six on one scale. A single submission has no trend.
  const latest = done.slice(0, 6).reverse()
  const chart = latest.length < 2 ? '' : `<div class="insight-chart" role="group" aria-label="Select an attempt, oldest to newest">
    ${latest.map((a, index) => {
      const ordinal = number(done.length - latest.length + index + 1)
      const label = `Attempt ${ordinal}, ${when(a)}, ${a.title}, ${rate(a)}`
      return `<button type="button" data-score-index="${index}" aria-pressed="${index === latest.length - 1}"
        aria-label="${e(label)}" title="${e(label)}">
        <strong>${rate(a)}</strong>
        <span class="insight-track"><i style="height:${pct(a.score.correct,a.score.total)}%"></i></span>
        <small>${index === latest.length - 1 ? 'Latest' : '#' + ordinal}</small>
      </button>`
    }).join('')}
  </div>`
  return `<section class="panel insight-scores">
    <div class="toolbar"><h2>Recent scores</h2>
      <button class="btn small" type="button" data-action="history">History ${icon('chevron')}</button></div>
    ${chart ? `<p class="muted">Select a bar to explore ${done.length > latest.length ? 'your last six attempts' : 'an attempt'}.</p>${chart}` : ''}
    <div class="insight-detail" aria-live="polite" aria-atomic="true"></div>
    <p class="muted">Scores count skipped questions. Accuracy counts answered questions only.</p>
  </section>`
}

function bindScores(root, done, {go, icon, e}) {
  const latest = done.slice(0, 6).reverse()
  const bars = [...root.querySelectorAll('[data-score-index]')]
  const detail = root.querySelector('.insight-detail')
  function show(index) {
    const a = latest[index], s = a.score
    const target = !a.imported && a.pass != null ? `<span>Target ${e(a.pass)}%</span>` : ''
    bars.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)))
    detail.innerHTML = `<div class="insight-session">
      <div><small>${type(a)} · ${when(a)}${sessionTime(a)}</small><h3>${e(a.title)}</h3></div>
      <div class="insight-score"><strong>${rate(a)}</strong>${target}</div>
    </div>
    <div class="insight-split" aria-hidden="true">
      <i style="flex-grow:${e(s.correct)}"></i><i style="flex-grow:${e(s.wrong)}"></i><i style="flex-grow:${e(s.skipped)}"></i>
    </div>
    <div class="insight-key">
      <span>${number(s.correct)} correct</span><span>${number(s.wrong)} incorrect</span><span>${number(s.skipped)} skipped</span>
    </div>
    <button type="button" class="btn small">View result ${icon('arrow')}</button>`
    detail.querySelector('button').onclick = () => go('result', {id:a.id})
  }
  bars.forEach((button, i) => {
    button.onclick = () => show(i)
    button.onkeydown = event => {
      const index = {ArrowLeft:i - 1, ArrowRight:i + 1, Home:0, End:bars.length - 1}[event.key]
      if (!Number.isInteger(index) || !bars[index]) return
      event.preventDefault()
      bars[index].focus()
      show(index)
    }
  })
  show(latest.length - 1)
}

function coverageCard(pool, done, {icon}) {
  // History stays intact when a course changes. Only active questions can
  // appear in the practice queue, in the same pools as Practice setup.
  const review = reviewMap(done)
  const covered = pool.map(q => review.get(q.id)).filter(Boolean)
  const now = Date.now()
  const due = covered.filter(r => r.due <= now).length
  const missed = covered.filter(r => r.outcome === 'wrong').length
  const remaining = pool.length - covered.length
  const next = covered.reduce((prev, r) => r.due > now ? Math.min(prev, r.due) : prev, Infinity)
  const queue = (filter, label, value, shape) => `<button type="button" class="insight-action"
    data-insight-filter="${filter}" ${!value ? 'disabled' : ''}>
    ${icon(shape)}<span>${label}</span><b>${number(value)}</b>${icon('chevron')}
  </button>`
  return `<section class="panel insight-coverage"><h2>Course coverage</h2>
    ${!pool.length ? '<p class="muted">There are no active questions in this course. Previous scores are still available.</p>' : `
      <div class="insight-progress">
        <div class="score-ring" style="--pc:${pct(covered.length,pool.length)}%"><b>${percent(covered.length,pool.length)}</b></div>
        <div><strong>${number(covered.length)} of ${number(pool.length)}</strong><p class="muted">Available questions answered at least once</p></div>
      </div>
      <div class="insight-actions">
        ${queue('due', 'Due for review', due, 'clock')}
        ${queue('missed', 'Retry missed', missed, 'sync')}
        ${queue('new', 'Unanswered', remaining, 'book')}
      </div>
      ${!due && Number.isFinite(next) ? `<small>Next review on ${date.format(next)}</small>` : ''}
      <button type="button" class="btn primary" data-insight-filter="all">Custom practice ${icon('arrow')}</button>`}
  </section>`
}

function topicPanel(topics) {
  return `<section class="panel insight-topics">
    <div class="toolbar"><h2>Topic scores</h2>
      ${topics.length > 1 ? `<select aria-label="Sort topics" data-topic-sort>
        <option value="low">Lowest scores first</option><option value="high">Highest scores first</option>
        <option value="most">Most questions first</option>
      </select>` : ''}</div>
    <p class="muted">${topics.length ? 'Across all completed attempts in this course, including skips and repeats.' : 'These results don’t include a topic breakdown.'}</p>
    <div data-topics></div>
  </section>`
}

function bindTopics(root, topics, courseId, {e, go, icon}) {
  let active
  const selector = root.querySelector('[data-topic-sort]')
  const list = root.querySelector('[data-topics]')
  function draw() {
    const rows = [...topics]
    if (selector?.value === 'high') rows.reverse()
    if (selector?.value === 'most') rows.sort((a,b) => b.total - a.total)
    const data = rows.map((t, i) => `<div class="insight-topic">
      <div><h3>${e(t.domain)}</h3><small>${number(t.correct)} of ${number(t.total)} correct</small></div>
      <div class="insight-grade">
        <div class="bar" aria-hidden="true"><i style="width:${pct(t.correct,t.total)}%"></i></div>
        <strong>${percent(t.correct,t.total)}</strong>
      </div>
      ${!active ? '' : active.has(t.domain) ? `<button class="btn small" type="button" data-topic="${i}" aria-label="Practice ${e(t.domain)}">Practice ${icon('arrow')}</button>` : '<small>Unavailable</small>'}
    </div>`)
    const expanded = list.querySelector('details')?.open
    list.innerHTML = data.slice(0,5).join('') + (rows.length > 5 ? `<details${expanded ? ' open' : ''}>
      <summary>${number(rows.length - 5)} more ${rows.length === 6 ? 'topic' : 'topics'}</summary>
      ${data.slice(5).join('')}</details>` : '')
    for (const button of list.querySelectorAll('[data-topic]')) {
      button.onclick = () => go('practice', {courseId, topic:rows[Number(button.dataset.topic)].domain})
    }
  }
  if (selector) selector.onchange = draw
  draw()
  return pool => {
    active = new Set(pool.map(q => q.domain))
    draw()
  }
}

export async function insights(root, ui) {
  const { e, icon, go, rerender } = ui
  const student = store.session?.user?.role === 'student' && !store.session.user.access?.permissions?.editCourses
  const available = courses()
  const sessions = attempts()
  const history = sessions.filter(a => a.score && (a.finishedAt || a.imported))
    .sort((a,b) => (b.finishedAt || 0) - (a.finishedAt || 0))
  const totals = new Map()
  for (const a of history) totals.set(a.courseId, (totals.get(a.courseId) || 0) + 1)
  // Make courses with results easy to find in a large library.
  const recent = new Map([...totals.keys()].map((id,i) => [id,i]))
  available.sort((a,b) => (recent.get(a.id) ?? Infinity) - (recent.get(b.id) ?? Infinity))
  const course = available.find(c => c.id === selectedCourse) ??
    (history.length ? null : available.find(c => c.id === sessions[0]?.courseId)) ?? available[0]
  if (!course) {
    root.innerHTML = `<div class="panel empty">${icon('book')}<h2>No active courses</h2>
      <p class="muted">${student ? 'Ask your admin to share a course with you.' : 'Add a course or restore an archived course to see your progress.'}</p>
      ${student ? '' : '<button type="button" class="btn primary" data-action="manage">Manage courses</button>'}</div>`
    return
  }
  selectedCourse = course.id
  const done = history.filter(a => a.courseId === course.id)
  const pending = sessions.find(a => a.courseId === course.id && !a.score)
  const picker = `<div class="insight-picker">
    <label class="field">Course
      <select data-insight-course>
        ${available.map(c => `<option value="${e(c.id)}" ${c.id === course.id ? 'selected' : ''}>${totals.has(c.id) ? '(' + number(totals.get(c.id)) + ') ' : ''}${e(c.examCode)} · ${e(c.title)}${c.instructor ? ' — ' + e(c.instructor) : ''}</option>`).join('')}
      </select>
    </label>
    ${pending ? `<button type="button" class="btn" data-continue>${icon('play')} Resume ${pending.mode === 'practice' ? 'practice' : 'mock exam'}</button>` : ''}
  </div>`
  function bindPractice(scope) {
    for (const el of scope.querySelectorAll('[data-insight-filter]')) {
      el.onclick = () => go('practice', {courseId:course.id, filter:el.dataset.insightFilter})
    }
  }
  function render(body) {
    root.innerHTML = `<div class="stack insights">${picker}${body}</div>`
    root.querySelector('[data-insight-course]').onchange = async event => {
      selectedCourse = event.target.value
      await rerender()
      document.querySelector('[data-insight-course]')?.focus({preventScroll:true})
    }
    if (pending) root.querySelector('[data-continue]').onclick = () => go('quiz', {id:pending.id})
    bindPractice(root)
  }
  if (!done.length) {
    const ready = course.tests.some(t => t.questionCount > 0)
    render(`<div class="panel empty">${icon('chart')}
      <h2>${ready ? 'No completed attempts yet' : 'No questions yet'}</h2>
      <p class="muted">${ready ? 'Finish a practice set or mock exam to see your scores and topics to review.'
        : student ? 'Ask your admin to add questions to this course.' : 'Add questions to this course before starting a practice set.'}</p>
      ${ready ? `<button type="button" class="btn primary" data-insight-filter="all">Start practice ${icon('arrow')}</button>` : ''}
    </div>`)
    return
  }

  // Scores and topics come from saved attempts. Only coverage needs a bank read.
  const right = done.reduce((n,a) => n + a.score.correct, 0)
  const wrong = done.reduce((n,a) => n + a.score.wrong, 0)
  const skipped = done.reduce((n,a) => n + a.score.skipped, 0)
  const answered = right + wrong
  const topics = summarize(done)
  const metric = (label, value, shape) => `<div><span class="stat-icon">${icon(shape)}</span><div><small>${label}</small><strong>${value}</strong></div></div>`
  render(`<div class="stats dashboard-stats">
    ${metric('Accuracy',percent(right,answered),'target')}
    ${metric('Completed attempts',number(done.length),'layers')}
    ${metric('Correct answers',number(right),'check')}
    ${metric('Skipped',number(skipped),'chevron')}
  </div>
  <div class="insight-grid">${scoresCard(done,ui)}${loadingView('coverage')}</div>${topicPanel(topics)}`)
  bindScores(root, done, ui)
  const enableTopics = bindTopics(root, topics, course.id, ui)
  const grid = root.querySelector('.insight-grid')
  // Each course owns its own grid. A slow response cannot update another course.
  async function loadCoverage() {
    const slot = grid.lastElementChild
    try {
      const pool = await courseIndex(course)
      if (slot !== grid.lastElementChild) return
      slot.outerHTML = coverageCard(pool, done, ui)
      bindPractice(grid.lastElementChild)
      enableTopics(pool)
    } catch {
      if (slot !== grid.lastElementChild) return
      slot.outerHTML = `<section class="panel insight-coverage">
        <h2>Course coverage</h2><p role="status">Couldn’t check which questions are available. Your scores are still here.</p>
        <button class="btn small" type="button" data-retry-coverage>${icon('sync')} Retry coverage</button>
      </section>`
      grid.querySelector('[data-retry-coverage]').onclick = () => {
        grid.lastElementChild.outerHTML = loadingView('coverage')
        void loadCoverage()
      }
    }
  }
  void loadCoverage()
}

