import { json, store } from './data.js'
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

const roles = {
  user:   { name:'User',   manageUsers:false, editCourses:false, viewResults:false },
  editor: { name:'Editor', manageUsers:false, editCourses:true,  viewResults:false },
  admin:  { name:'Admin',  manageUsers:true,  editCourses:true,  viewResults:true }
}
const grants = { manageUsers:'Manage users', editCourses:'Edit courses', viewResults:'View results' }
const grantKeys = Object.keys(grants)
function accessFor(user) {
  const role = user?.access?.role || 'user'
  const permissions = user?.access?.permissions || roles[role]
  return { role, permissions }
}
const sameAccess = (a,b) => a.role === b.role && grantKeys.every(k => a.permissions[k] === b.permissions[k])
const elevated = access => access.role !== 'user' || grantKeys.some(k => access.permissions[k])
const custom = access => grantKeys.some(k => roles[access.role][k] !== access.permissions[k])
const editable = (person, viewer) => viewer.manageUsers && person.id !== viewer.id &&
  !person.locked && (viewer.owner || !elevated(accessFor(person)))

function metrics(courses, scores) {
  return `<div class="student-metrics">
    ${courses != null ? `<div><small>Courses</small><b>${e(courses)}</b></div>` : ''}
    ${scores ? `<div><small>Completed</small><b>${e(scores.completed ?? 0)}</b></div>
    <div><small>Overall score</small><b>${scores.accuracy == null ? '—' : e(scores.accuracy) + '%'}</b></div>` : ''}
  </div>`
}

// The owner is the authenticated profile, never an invitation record. Keep
// this summary separate from list indexes and every account-change action.
function ownerRow(login) {
  let completed = 0, correct = 0, total = 0
  for (const {kind, value} of store.rows.values()) {
    if (kind !== 'attempt' || !value?.score) continue
    completed++
    correct += value.score.correct
    total += value.score.total
  }
  const accuracy = total ? Math.round(100 * correct / total) : null
  return `<article class="student-row owner-row" aria-labelledby="directory-owner owner-role">
    <div class="student-summary">
      <div class="row">
        <span class="avatar" aria-hidden="true">${e(login[0].toUpperCase())}</span>
        <div class="grow"><div class="row"><h3 id="directory-owner">${e(login)}</h3>
          <span class="pill student-state"><svg class="icon" viewBox="0 0 24 24" fill="none"
            stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 3 4 6v6c0 4 4 8 8 9 4-1 8-5 8-9V6L12 3Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>
          </svg>Protected</span></div>
          <small><strong id="owner-role">Owner (You)</strong> · Full access</small>
        </div>
      </div>
      ${metrics('All', {completed, accuracy})}
    </div>
  </article>`
}

function row(s, index, available, viewer) {
  const manage = editable(s, viewer)
  const scores = viewer.viewResults && Array.isArray(s.results)
  const access = accessFor(s)
  const expired = !s.inviteExpiresAt || s.inviteExpiresAt <= Date.now()
  const status = !s.active ? 'Suspended' : s.enrolled ? 'Active' : !manage ? 'Pending' : expired ? 'Needs invite' : 'Invited'
  const activity = s.lastActive ? 'Last active ' + date(s.lastActive) : 'No activity yet'
  const hint = manage && s.active && !s.enrolled && !expired ? 'Invite expires ' + date(s.inviteExpiresAt, true) :
    s.lastActive === undefined ? '' : activity
  const showCourses = viewer.manageUsers && Array.isArray(s.courseIds)
  return `<article class="student-row" data-index="${index}" aria-labelledby="student-${index}">
    <div class="student-summary">
      <div class="row">
        <span class="avatar" aria-hidden="true">${e(s.username[0].toUpperCase())}</span>
        <div class="grow"><div class="row"><h3 id="student-${index}">${e(s.username)}</h3>
          <span class="pill student-state ${!s.active ? 'skipped' : s.enrolled ? 'correct' : ''}">${status}</span></div>
          <small><strong>${roles[access.role].name}${custom(access) ? ' (custom)' : ''}</strong>${hint ? ' · ' + e(hint) : ''}</small>
        </div>
      </div>
      ${metrics(showCourses ? (access.permissions.editCourses ? 'All' :
        s.courseIds.filter(id => available.has(id)).length) : null, scores ? s : null)}
    </div>
    <div class="actions">
      ${manage ? button('access', icon('settings') + ' Access') : ''}
      ${scores ? button('results', icon('chart') + ' Results') : ''}
      ${manage && s.active ? button('invite', s.enrolled ? 'Reset password' : 'New invite') : ''}
      ${manage ? button('status', s.active ? 'Suspend' : 'Restore access', s.active ? 'small student-suspend' : 'small') : ''}
    </div>
  </article>`
}

// Keep the invitation out of the directory, URL bar, clipboard until requested,
// and any persistent storage. Remove the dialog contents when dismissed.
function showInvite(form, username, { inviteUrl, expiresAt }) {
  form.classList.add('student-compact')
  form.innerHTML = `<span class="pill correct">${icon('check')} Ready to share</span>
    <h2 id="student-title">Invite ${e(username)}</h2>
    <p>Copy this link now and send it privately to <b>${e(username)}</b>. Anyone with the link can set the account password.</p>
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

function roleFields(access, editing) {
  return `<section class="user-authority" aria-label="Role and permissions">
    <div class="user-role">
      <label class="field">Role<select name="accessRole" ${editing ? 'autofocus' : ''}>
        ${Object.entries(roles).map(([key, preset]) =>
          `<option value="${key}" ${key === access.role ? 'selected' : ''}>${preset.name}</option>`).join('')}
      </select></label>
      <button type="button" class="btn small" id="permission-toggle" aria-expanded="false" aria-controls="permission-options">
        <span>Permissions</span>${icon('chevron')}
      </button>
    </div>
    <div id="permission-options" role="group" aria-label="Individual permissions" hidden>
      ${grantKeys.map(key => `<label class="checkbox"><input type="checkbox" name="${key}" ${access.permissions[key] ? 'checked' : ''}>${grants[key]}</label>`).join('')}
      <small>Changing roles resets these permissions to the new role’s defaults.</small>
    </div>
    <small id="access-scope" aria-live="polite"></small>
  </section>`
}

function describeAccess({ editCourses, manageUsers, viewResults }) {
  const permissions = []
  if (editCourses) permissions.push('Can read and edit the entire shared library.')
  if (manageUsers) permissions.push('Can manage regular users and assign ' + (editCourses ? 'any course.' : 'courses they can access.'))
  if (viewResults) permissions.push('Can see regular users’ scores.')
  if (!permissions.length) return 'Can study assigned courses and see personal results.'
  return permissions.join(' ')
}

function coursePicker(form, courses, student, owner) {
  const initial = accessFor(student)
  const available = new Set(courses.map(c => c.id))
  const assigned = new Set(student?.courseIds.filter(id => available.has(id)) || [])
  const unavailable = student ? student.courseIds.length - assigned.size : 0
  const list = [...courses].sort((a, b) => Number(assigned.has(b.id)) - Number(assigned.has(a.id)))
  form.innerHTML = `<h2 id="student-title">${student ? 'Access for ' + e(student.username) : 'Invite user'}</h2>
    ${student ? '' : `<label class="field">Username<input type="text" name="username" autocomplete="off" autocapitalize="none"
      required minlength="3" maxlength="40" spellcheck="false" pattern="[a-zA-Z0-9._\\-]{3,40}" autofocus>
      <small>Use 3–40 letters, numbers, periods, underscores or hyphens. “admin” is reserved.</small></label>`}
    ${owner ? roleFields(initial, !!student) : ''}
    <div class="stack student-picker">
      <h3 id="course-access-title">Course access</h3>
      <small>Only assign courses you have permission to share.</small>
      <div class="row">
        <label class="search grow">${icon('search')}<input type="search" aria-label="Search courses" autocomplete="off"
          placeholder="Course, code or instructor" ${student && !owner ? 'autofocus' : ''}></label>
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
      ${unavailable ? `<small>${unavailable === 1 ? 'One assigned course is' : unavailable + ' assigned courses are'} unavailable. Changing course selection removes unavailable assignments.</small>` : ''}
    </div>
    <small class="access-note" aria-live="polite"></small>
    ${actions(student ? 'Save access' : 'Create invite')}`
  const role = owner && form.elements.accessRole
  const note = form.querySelector('.access-note')
  const picker = form.querySelector('.student-picker')
  const toggle = form.querySelector('#permission-toggle')
  const readAccess = () => role ? {
    role:role.value,
    permissions:Object.fromEntries(grantKeys.map(k => [k,form.elements[k].checked]))
  } : initial
  if (role) {
    const options = form.querySelector('#permission-options')
    toggle.onclick = () => {
      options.hidden = !options.hidden
      toggle.setAttribute('aria-expanded', String(!options.hidden))
    }
    role.onchange = () => {
      for (const key of grantKeys) form.elements[key].checked = roles[role.value][key]
      filter()
    }
  }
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
  const coursesChanged = ids => ids.length !== assigned.size || ids.some(id => !assigned.has(id))
  const submit = form.querySelector('[type=submit]')
  function filter(event) {
    const access = readAccess()
    const policyChanged = !sameAccess(initial, access)
    const replacement = student && policyChanged && elevated(access) && (!student.enrolled || student.delegatedCredential)
    if (role && (!event || event.target?.name === 'accessRole' || grantKeys.includes(event.target?.name))) {
      const total = grantKeys.filter(k => access.permissions[k]).length
      toggle.querySelector('span').textContent = 'Permissions · ' + total
      picker.hidden = access.permissions.editCourses
      form.querySelector('#access-scope').textContent = describeAccess(access.permissions)
    }
    if (student) submit.textContent = replacement ? 'Save & issue invite' : 'Save access'
    const message = !student ? 'Share the private invite link so the user can choose a password.' :
      replacement && !student.active ? 'Restore access before issuing a new invite for this role.' :
      replacement ? 'Saving will replace the current sign-in or invite. Send the new link privately to the user.' :
      'The user must sign in again after access changes.'
    if (note.textContent !== message) note.textContent = message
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
    if (student) submit.disabled = !!(replacement && !student.active) ||
      (!policyChanged && (access.permissions.editCourses || !coursesChanged(ids)))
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
  return () => {
    const access = readAccess()
    const ids = selected()
    const body = student ? { action:'access', id:student.id } :
      { action:'create', username:form.elements.username.value }
    if (owner && (!student || !sameAccess(initial,access))) body.access = access
    // Full-library editing temporarily supersedes course assignments. Keep
    // the previous selection intact for when the owner removes that grant.
    if (!student) body.courseIds = access.permissions.editCourses ? [] : ids
    else if (!body.access || (!access.permissions.editCourses && coursesChanged(ids))) body.courseIds = ids
    return body
  }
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
      '<p>This user hasn’t completed a practice set or mock exam yet.</p>'}`
}

function confirmation(form, student, cmd) {
  const { active, enrolled, username, id } = student
  const [title, text, label] = cmd === 'status' ? active ?
    ['Suspend', 'This signs the user out and blocks access. Their saved results stay in your library.', 'Suspend'] :
    ['Restore access for', 'This enables the account again. Check the assigned courses before restoring access.', 'Restore access'] :
    enrolled ? ['Reset password for', 'This signs the user out and replaces their login with a one-time password setup link. Saved progress stays intact.', 'Create reset link'] :
    ['Replace invite for', 'Any previous link will stop working. Share the new link directly with this user.', 'Replace invite']
  form.classList.add('student-compact')
  form.innerHTML = `<h2 id="student-title">${title} ${e(username)}?</h2><p>${text}</p>${actions(label)}`
  return () => cmd === 'status' ? { action:cmd, id, active:!active } : { action:cmd, id }
}

export async function students(root, ui) {
  const { courses, students: list } = await json(endpoint)
  const actor = store.session?.user
  const owner = !actor?.role
  const { permissions } = accessFor(actor)
  const viewer = { id:actor?.id, owner, manageUsers:owner || permissions.manageUsers,
    viewResults:owner || permissions.viewResults }
  const available = new Set(courses.map(c => c.id))
  const self = owner && actor?.login && !store.session.local ? ownerRow(actor.login) : ''
  const count = list.length + (self ? 1 : 0)
  const enrolled = list.filter(s => s.active && s.enrolled).length + (self ? 1 : 0)
  const pending = list.filter(s => s.active && !s.enrolled && s.inviteExpiresAt > Date.now()).length
  const description = owner ? 'Choose a role, adjust individual permissions and assign courses. Only the owner can grant elevated access.' :
    viewer.manageUsers ? 'Invite regular users, manage their sign-in and assign courses. Ask the owner to change roles or permissions.' :
    'View scores for regular users. Account access and course assignments are managed separately.'
  root.innerHTML = `<div class="panel student-intro toolbar">
    <div class="row"><span class="stat-icon">${people}</span><div class="grow">
      <h2>${viewer.manageUsers ? 'Invite-only access' : 'User results'}</h2><p class="muted">${description}</p>
    </div></div>${viewer.manageUsers ? button('create', icon('plus') + ' Invite user', 'primary') : ''}</div>
    <section class="panel stack student-directory">
      <div class="toolbar"><div class="row"><h2>User list</h2><span class="pill">${count}</span></div>
        <div class="actions"><small>${enrolled} active${viewer.manageUsers ? ' · ' + pending + ' pending' : ''}</small>${button('refresh', icon('sync') + ' Refresh')}</div></div>
      ${count ? `<div>${self}${list.map((s,i) => row(s, i, available, viewer)).join('')}</div>` :
        `<div class="empty"><span class="avatar">${people}</span><h3>No users yet</h3><p class="muted">${viewer.manageUsers ? 'Invite your first user to share courses.' : 'Results will appear here when users complete their sessions.'}</p></div>`}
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
    if (cmd === 'create' ? !viewer.manageUsers : !student) return
    if (cmd === 'results' && !(viewer.viewResults && Array.isArray(student.results))) return
    if (cmd !== 'create' && cmd !== 'results' && !editable(student,viewer)) return
    const dialog = ui.modal('<form method="dialog" class="stack student-dialog" autocomplete="off"></form>')
    const form = dialog.querySelector('.student-dialog')
    const picker = cmd === 'create' || cmd === 'access'
    const read = picker ? coursePicker(form, courses, student, owner) : cmd === 'results' ?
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
        if (result.inviteUrl) {
          form.oninput = null
          showInvite(form, body.username || student.username, result)
        } else {
          ui.close()
          ui.toast(cmd === 'access' ? 'Access saved' : body.active ? 'Access restored' : 'User suspended')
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
