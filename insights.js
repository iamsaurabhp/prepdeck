import { attempts, courses, coursePool } from './data.js'
import { pct, reviewMap, summarize } from './engine.js'

let selectedCourse = ''
const number = n => n.toLocaleString('en-US')
const date = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

export async function insights(root, ui) {
  const { e, icon, go, rerender } = ui
  const available = courses()
  const history = attempts().filter(a => a.score && (a.finishedAt || a.imported)).sort((a, b) => b.finishedAt - a.finishedAt)
  const recent = history.find(a => available.some(c => c.id === a.courseId))
  const course = available.find(c => c.id === selectedCourse) ??
    available.find(c => c.id === recent?.courseId) ?? available[0]
  if (!course) {
    root.innerHTML = '<div class="panel empty"><h2>No active courses</h2><p class="muted">Add a course or restore an archived course to see your progress.</p></div>'
    return
  }
  selectedCourse = course.id
  const done = history.filter(a => a.courseId === course.id)
  const picker = `<div class="toolbar">
    <label class="field" style="min-width:0;max-width:100%">Course
      <select data-insight-course style="width:100%;max-width:100%">
        ${available.map(c => `<option value="${e(c.id)}" ${c.id === course.id ? 'selected' : ''}>${e(c.examCode)} · ${e(c.title)}${c.instructor ? ' — ' + e(c.instructor) : ''}</option>`).join('')}
      </select>
    </label>
  </div>`
  function button(filter, title, primary = false) {
    return `<button type="button" class="btn ${primary ? 'primary' : 'small'}" data-insight-filter="${filter}">${title} ${icon('arrow')}</button>`
  }
  function render(body) {
    root.innerHTML = `<div class="stack">${picker}${body}</div>`
    root.querySelector('[data-insight-course]').onchange = event => {
      selectedCourse = event.target.value
      rerender()
    }
    for (const el of root.querySelectorAll('[data-insight-filter]')) {
      el.onclick = () => go('practice', {courseId: course.id, filter: el.dataset.insightFilter})
    }
  }
  if (!done.length) {
    const ready = course.tests.some(t => t.questionCount > 0)
    render(`<div class="panel empty">
      ${icon('chart')}
      <h2>${ready ? 'No completed attempts yet' : 'No questions yet'}</h2>
      <p class="muted">${ready ? 'Finish a practice set or mock test to see your scores and topics to review.' : 'Add questions to this course before starting a practice set.'}</p>
      ${ready ? button('all', 'Start practice', true) : ''}
    </div>`)
    return
  }

  // Report historical scores as submitted. Only currently available questions
  // belong in the coverage and practice queues, even if a test was archived.
  const pool = await coursePool(course)
  const review = reviewMap(done)
  const covered = pool.map(q => review.get(q.id)).filter(Boolean)
  const now = Date.now()
  const due = covered.filter(r => r.due <= now).length
  const missed = covered.filter(r => r.outcome === 'wrong').length
  const right = done.reduce((n, a) => n + a.score.correct, 0)
  const wrong = done.reduce((n, a) => n + a.score.wrong, 0)
  const skipped = done.reduce((n, a) => n + a.score.skipped, 0)
  const answered = right + wrong
  const topics = summarize(done)
  const bar = (n, d) => `<div class="bar" aria-hidden="true"><i style="width:${pct(n, d)}%"></i></div>`
  const metric = (label, value) => `<div><small>${label}</small><strong>${value}</strong></div>`
  function result(label, caption, correct, total) {
    return `<div class="list-row">
      <div style="min-width:0;flex:1;overflow-wrap:anywhere">
        <div class="row" style="display:flex;justify-content:space-between;align-items:baseline;gap:12px">
          <strong>${e(label)}</strong><b>${pct(correct, total)}%</b>
        </div>
        <small class="muted">${caption}${number(correct)} of ${number(total)} correct</small>
        <div style="margin-top:8px">${bar(correct, total)}</div>
      </div>
    </div>`
  }
  const topicRow = t => result(t.domain, '', t.correct, t.total)
  const last = done.slice(0, 5)
  render(`
    <div class="stats">
      ${metric('Accuracy', answered ? pct(right, answered) + '%' : '—')}
      ${metric('Completed attempts', number(done.length))}
      ${metric('Correct answers', number(right))}
      ${metric('Skipped', number(skipped))}
    </div>
    <div class="panel stack">
      <div class="row" style="display:flex;justify-content:space-between;align-items:center">
        <h2>Course coverage</h2>
        <span class="pill">${pool.length ? pct(covered.length, pool.length) + '%' : '—'}</span>
      </div>
      ${bar(covered.length, pool.length)}
      <p class="muted">${number(covered.length)} of ${number(pool.length)} available questions answered at least once. Accuracy counts only submitted answers.</p>
      <div class="actions">
        ${due ? button('due', 'Review due (' + number(due) + ')', true) : '<span class="muted">No reviews due</span>'}
        ${missed ? button('missed', 'Retry missed (' + number(missed) + ')', !due) : '<span class="muted">No missed questions</span>'}
        ${pool.length ? button('all', 'Custom practice', !due && !missed) : ''}
      </div>
    </div>
    <div class="grid2">
      <section class="panel">
        <h2>Recent scores</h2>
        <p class="muted">Newest first. Scores include skipped questions.</p>
        ${last.map(a => result(a.title, (a.imported?'Imported review':e(date.format(a.finishedAt))) + ' · ', a.score.correct, a.score.total)).join('')}
      </section>
      <section class="panel">
        <h2>Topic scores</h2>
        <p class="muted">Lowest first across all completed attempts in this course.</p>
        ${topics.slice(0, 5).map(topicRow).join('')}
        ${topics.length > 5 ? `<details><summary style="cursor:pointer">Show ${topics.length - 5} more topics</summary>${topics.slice(5).map(topicRow).join('')}</details>` : ''}
      </section>
    </div>`)
}

