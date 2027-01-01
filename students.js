import { json } from './data.js'
import { date, e, icon, busyButton } from './ui.js'

const endpoint = '/api/students'
const send = body => json(endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  redirect: 'error', body: JSON.stringify(body)
})
const people = `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
  <circle cx="9" cy="7" r="3.5"/><path d="M2 20v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 4a3.5 3.5 0 0 1 0 6.5m2 3A6 6 0 0 1 22 19v1"/></svg>`
const button = (cmd, title, cls = 'small') =>
  `<button type="button" data-student="${cmd}" class="btn ${cls}">${title}</button>`
const actions = title => `<p role="alert"></p><div class="actions end">${button('cancel', 'Cancel', '')}
  <button type="submit" class="btn primary">${title}</button></div>`

function row(s, index, available) {
  const expired = !s.inviteExpiresAt || s.inviteExpiresAt <= Date.now()
  const status = !s.active ? 'Suspended' : s.enrolled ? 'Active' : expired ? 'Needs invite' : 'Invited'
  const activity = s.lastActive ? 'Last active ' + date(s.lastActive) : 'No activity yet'
  const hint = s.active && !s.enrolled && !expired ? 'Invite expires ' + date(s.inviteExpiresAt, true) : activity
  return `<article class="student-row" data-index="${index}" aria-labelledby="student-${index}">
    <div class="student-summary">
      <div class="row">
        <span class="avatar" aria-hidden="true">${e(s.username[0].toUpperCase())}</span>
        <div class="grow"><div class="row"><h3 id="student-${index}">${e(s.username)}</h3>
          <span class="pill student-state ${!s.active ? 'skipped' : s.enrolled ? 'correct' : ''}">${status}</span></div>
          <small>${e(hint)}</small>
        </div>
      </div>
      <div class="student-metrics">
        <div><small>Courses</small><b>${s.courseIds.filter(id => available.has(id)).length}</b></div>
        <div><small>Completed</small><b>${e(s.completed)}</b></div>
        <div><small>Overall score</small><b>${s.accuracy == null ? '—' : e(s.accuracy) + '%'}</b></div>
      </div>
    </div>
    <div class="actions">
      ${button('access', icon('book') + ' Courses')}
      ${button('results', icon('chart') + ' Results')}
      ${s.active ? button('invite', s.enrolled ? 'Reset password' : 'New invite') : ''}
      ${button('status', s.active ? 'Suspend' : 'Restore access', s.active ? 'small student-suspend' : 'small')}
    </div>
  </article>`
}

// Keep the invitation out of the directory, URL bar, clipboard until requested,
// and any persistent storage. Remove the dialog contents when dismissed.
function showInvite(form, username, { inviteUrl, expiresAt }) {
  form.classList.add('student-compact')
  form.innerHTML = `<span class="pill correct">${icon('check')} Ready to share</span>
    <h2 id="student-title">Invite ${e(username)}</h2>
    <p>Copy this link now and send it privately to <b>${e(username)}</b>. Whoever opens it can set the password for this student.</p>
    <label class="field">One-time link<input type="text" readonly autocomplete="off" spellcheck="false"></label>
    <small>Expires ${e(date(expiresAt, true))} in your local time. If you lose this link, create a new one.</small>
    <p class="muted" role="status"></p>
    <div class="actions end">${button('cancel', 'Done', '')}${button('copy', 'Copy link', 'primary')}</div>`
  const input = form.querySelector('input')
  input.value = inviteUrl
  input.onclick = () => input.select()
  const copy = form.querySelector('[data-student=copy]')
  const status = form.querySelector('[role=status]')
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(input.value)
      copy.textContent = 'Copied'
      status.textContent = 'Link copied to your clipboard.'
    } catch {
      input.focus()
      input.select()
      status.textContent = 'Use Copy on the selected link to share it privately.'
    }
  }
  form.closest('dialog').scrollTop = 0
  copy.focus()
}

function coursePicker(form, courses, student) {
  const available = new Set(courses.map(c => c.id))
  const assigned = new Set(student?.courseIds.filter(id => available.has(id)) || [])
  const unavailable = student ? student.courseIds.length - assigned.size : 0
  const list = [...courses].sort((a, b) => Number(assigned.has(b.id)) - Number(assigned.has(a.id)))
  form.innerHTML = `<h2 id="student-title">${student ? 'Courses for ' + e(student.username) : 'Invite student'}</h2>
    ${student ? '' : `<label class="field">Username<input type="text" name="username" autocomplete="off" autocapitalize="none"
      required minlength="3" maxlength="40" spellcheck="false" pattern="[a-zA-Z0-9._\\-]{3,40}" autofocus>
      <small>Use 3–40 letters, numbers, periods, underscores or hyphens. “admin” is reserved.</small></label>`}
    <div class="stack student-picker">
      <h3 id="course-access-title">Course access</h3>
      <small>Only assign courses you have permission to share.</small>
      <div class="row">
        <label class="search grow">${icon('search')}<input type="search" aria-label="Search courses" autocomplete="off"
          placeholder="Course, code or instructor" ${student ? 'autofocus' : ''}></label>
        <label class="checkbox"><input type="checkbox" name="only"> Selected only</label>
      </div>
      <div class="toolbar">
        <div class="row">
          ${button('select-all', 'Select all')}
          ${button('clear-all', 'Clear all')}
        </div>
        <span class="pill" role="status"></span>
      </div>
      <div class="student-courses" role="group" aria-labelledby="course-access-title">
        ${list.map(c => `<label class="student-course"><input type="checkbox" name="course" value="${e(c.id)}" ${assigned.has(c.id) ? 'checked' : ''}>
          <span><strong>${e(c.title)}</strong><small>${e([c.examCode, c.instructor].filter(Boolean).join(' · '))}</small></span></label>`).join('')}
        <p class="muted" hidden></p>
      </div>
    </div>
    ${unavailable ? `<small>${unavailable === 1 ? 'One assigned course is' : unavailable + ' assigned courses are'} unavailable. Saving changes will remove those assignments. Restore archived courses first to keep them.</small>` : ''}
    <small>${student ? 'This student will need to sign in again after access changes.' :
      'You’ll get a private link to share. Your student will choose their own password.'}</small>
    ${actions(student ? 'Save access' : 'Create invite')}`
  const search = form.querySelector('[type=search]')
  const only = form.elements.only
  const selectAll = form.querySelector('[data-student=select-all]')
  const clearAll = form.querySelector('[data-student=clear-all]')
  const status = form.querySelector('[role=status]')
  const empty = form.querySelector('.student-courses p')
  const choices = Array.from(form.querySelectorAll('.student-course'), label => ({
    label, input: label.querySelector('input'), text: label.textContent.toLowerCase()
  }))
  const selected = () => choices.filter(c => c.input.checked).map(c => c.input.value)
  const submit = form.querySelector('[type=submit]')
  function filter(event) {
    const query = search.value.trim().toLowerCase()
    const terms = query.split(/\s+/)
    let visible = 0, checked = 0
    for (const { label, input, text } of choices) {
      label.hidden = (only.checked && !input.checked) || !terms.every(term => text.includes(term))
      if (label.hidden) continue
      visible++
      if (input.checked) checked++
    }
    if (event?.target === search) empty.parentElement.scrollTop = 0
    if (only.checked && event?.target?.name === 'course' && !event.target.checked) {
      const index = choices.findIndex(c => c.input === event.target)
      const next = choices.slice(index + 1).find(c => !c.label.hidden) || choices.findLast(c => !c.label.hidden)
      ;(next?.input || only).focus()
    }
    const ids = selected()
    status.textContent = ids.length + ' of ' + choices.length + ' selected'
    selectAll.textContent = query ? 'Select matches (' + visible + ')' : 'Select all'
    clearAll.textContent = query ? 'Clear matches' : 'Clear all'
    selectAll.disabled = visible === checked
    clearAll.disabled = checked === 0
    empty.hidden = !!visible
    empty.textContent = only.checked && !ids.length ? 'No selections yet. Clear “Selected only” to browse courses.' :
      !list.length ? 'No courses available.' : 'No matches. Try another course code or name.'
    if (student) submit.disabled = ids.length === assigned.size && ids.every(id => assigned.has(id))
  }
  function setVisible(checked) {
    for (const { label, input } of choices) {
      if (!label.hidden) input.checked = checked
    }
    filter()
  }
  selectAll.onclick = () => setVisible(true)
  clearAll.onclick = () => setVisible(false)
  form.oninput = filter
  search.onkeydown = ev => { if (ev.key === 'Enter') ev.preventDefault() }
  filter()
  if (!student) {
    const username = form.elements.username
    username.oninput = () => username.setCustomValidity(username.value.toLowerCase() === 'admin' ? 'Choose another username.' : '')
  }
  return () => student ? { action:'access', id:student.id, courseIds:selected() } :
    { action:'create', username:form.elements.username.value, courseIds:selected() }
}

function results(form, student) {
  const items = student.results || []
  form.innerHTML = `<div class="dialog-heading"><h2 id="student-title">Results for ${e(student.username)}</h2>
      ${button('cancel', 'Close', '')}</div>
    ${items.length ? `<div class="student-tests">${items.map(t => `<div class="list-row">
      <div class="grow"><b>${e(t.title)}</b>
      <div class="muted">${t.mode === 'mock' ? 'Mock exam' : 'Practice'} · ${e(date(t.finishedAt, true))}</div></div>
      <span class="pill">${e(t.correct)} / ${e(t.total)} correct</span>
    </div>`).join('')}</div><small>Showing up to 10 recent completed sessions.</small>` :
      '<p>This student hasn’t completed a practice set or mock exam yet.</p>'}`
}

function confirmation(form, student, cmd) {
  const { active, enrolled, username, id } = student
  const [title, text, label] = cmd === 'status' ? active ?
    ['Suspend', 'This signs the student out and blocks access. Their saved results stay in your library.', 'Suspend'] :
    ['Restore access for', 'This enables the account again. Check the assigned courses before restoring access.', 'Restore access'] :
    enrolled ? ['Reset password for', 'This signs the student out and replaces their login with a one-time password setup link. Saved progress stays intact.', 'Create reset link'] :
    ['Replace invite for', 'Any previous link will stop working. Share the new link directly with this student.', 'Replace invite']
  form.classList.add('student-compact')
  form.innerHTML = `<h2 id="student-title">${title} ${e(username)}?</h2><p>${text}</p>${actions(label)}`
  return () => cmd === 'status' ? { action:cmd, id, active:!active } : { action:cmd, id }
}

export async function students(root, ui) {
  const { courses, students: list } = await json(endpoint)
  const available = new Set(courses.map(c => c.id))
  const enrolled = list.filter(s => s.active && s.enrolled).length
  const pending = list.filter(s => s.active && !s.enrolled && s.inviteExpiresAt > Date.now()).length
  root.innerHTML = `<div class="panel student-intro toolbar">
    <div class="row"><span class="stat-icon">${people}</span><div class="grow">
      <h2>Invite-only access</h2><p class="muted">Students can see their own results and the courses you assign. You can see each student’s scores.</p>
    </div></div>${button('create', icon('plus') + ' Invite student', 'primary')}</div>
    <section class="panel stack student-directory">
      <div class="toolbar"><div class="row"><h2>Student list</h2><span class="pill">${list.length}</span></div>
        <div class="actions"><small>${enrolled} active · ${pending} pending</small>${button('refresh', icon('sync') + ' Refresh')}</div></div>
      ${list.length ? `<div>${list.map((s,i) => row(s, i, available)).join('')}</div>` :
        `<div class="empty"><span class="avatar">${people}</span><h3>No students yet</h3><p class="muted">Invite your first student to start tracking their progress here.</p></div>`}
    </section>`

  root.onclick = async ev => {
    const target = ev.target.closest('[data-student]')
    if (!target || target.disabled) return
    const cmd = target.dataset.student
    if (cmd === 'refresh') {
      const restore = busyButton(target, 'Refreshing…')
      try { await ui.rerender() }
      finally { restore() }
      return
    }
    const student = list[target.closest('[data-index]')?.dataset.index]
    const dialog = ui.modal('<form method="dialog" class="stack student-dialog" autocomplete="off"></form>')
    const form = dialog.querySelector('.student-dialog')
    const picker = cmd === 'create' || cmd === 'access'
    const read = picker ? coursePicker(form, courses, student) : cmd === 'results' ?
      results(form, student) : confirmation(form, student, cmd)
    let saving = false, changed = false
    const preventDismiss = event => { if (saving) event.preventDefault() }
    dialog.setAttribute('aria-labelledby', 'student-title')
    dialog.addEventListener('cancel', preventDismiss)
    dialog.addEventListener('close', () => {
      dialog.removeEventListener('cancel', preventDismiss)
      if (dialog.contains(form)) dialog.removeAttribute('aria-labelledby')
      form.remove()
      if (changed && root.isConnected) ui.rerender()
    }, { once:true })
    form.onclick = event => {
      if (!saving && event.target.closest('[data-student=cancel]')) ui.close()
    }
    form.onsubmit = async event => {
      event.preventDefault()
      if (saving || changed || !read) return
      const body = read()
      const submit = form.querySelector('[type=submit]')
      if (submit.disabled) return
      const error = form.querySelector('[role=alert]')
      const restore = busyButton(submit, cmd === 'create' ? 'Creating invite…' : 'Saving…')
      error.textContent = ''
      saving = true
      form.inert = true
      form.setAttribute('aria-busy', 'true')
      try {
        const result = await send(body)
        changed = true
        if (cmd === 'create' || cmd === 'invite') {
          form.oninput = null
          showInvite(form, body.username || student.username, result)
        } else {
          ui.close()
          ui.toast(cmd === 'access' ? 'Course access saved' : body.active ? 'Access restored' : 'Student suspended')
        }
      } catch (err) {
        error.textContent = err.message
        error.scrollIntoView({ block:'nearest' })
      } finally {
        restore()
        saving = false
        form.inert = false
        form.removeAttribute('aria-busy')
        form.querySelector('[data-student=copy]')?.focus()
      }
    }
    form.querySelector('[autofocus], [data-student=cancel]')?.focus({preventScroll:true})
    dialog.scrollTop = 0
  }
}
