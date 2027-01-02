import { courses, questions, put, value, row, imageSource, upload, json } from './data.js'
import { busyButton } from './ui.js'

const view = { courseId: null, testId: null, archived: false, search: '', page: 0 }
const uid = () => 'user-' + crypto.randomUUID()
const letter = i => String.fromCharCode(65 + i)
const text = blocks => blocks.map(b => b.text).join(' ').trim()
const edited = q => {
  const { version, ...fields } = q
  return fields
}

// Never save calculated counts or the list of child tests back into an override.
function override(kind, item) {
  if (kind === 'question') return edited(item)
  const saved = { ...value(kind, item.id), id: item.id }
  if (kind === 'course') delete saved.tests
  else saved.courseId = item.courseId
  return saved
}

async function commit(ui, kind, data, expected, message, created = false) {
  if ((row(kind, data.id)?.version || 0) !== expected) {
    throw new Error('A newer version is available. Reopen the editor before saving.')
  }
  await put(kind, data.id, data)
  // Newly added records are appended. Show that page even if the user was
  // filtering the list when they opened the editor.
  if (created) Object.assign(view, { search: '', archived: false, page: Infinity })
  ui.close()
  ui.toast(message)
  await ui.rerender()
}

// A save owns its modal until it resolves. Otherwise a late response can
// accidentally close the next editor, including any new unsaved work.
function bindEditor(dialog, content) {
  dialog.setAttribute('aria-labelledby', 'editor-heading')
  const guard = event => { if (content.inert) event.preventDefault() }
  dialog.addEventListener('cancel', guard)
  dialog.addEventListener('close', () => {
    dialog.removeEventListener('cancel', guard)
    if (dialog.contains(content)) {
      dialog.removeAttribute('aria-labelledby')
      content.remove()
    }
  }, {once:true})
}

function formDialog(ui, title, fields, action, onSave) {
  const dialog = ui.modal('<form class="stack manage-dialog">' +
    '<h2 id="editor-heading">' + ui.e(title) + '</h2>' + fields +
    '<p role="alert" hidden></p><div class="actions">' +
    '<button type="button" class="btn ghost" data-cancel>Cancel</button>' +
    '<button type="submit" class="btn primary">' + action + '</button></div></form>')
  const form = dialog.querySelector('form.manage-dialog')
  bindEditor(dialog, form)
  form.querySelector('[data-cancel]').onclick = () => ui.close()
  const error = form.querySelector('[role="alert"]')
  form.onsubmit = async event => {
    event.preventDefault()
    if (form.dataset.busy) return
    const submit = form.querySelector('[type="submit"]')
    const restore = busyButton(submit, 'Saving…')
    form.dataset.busy = 'true'
    form.inert = true
    error.hidden = true
    try { await onSave(new FormData(form)) }
    catch (err) {
      form.inert = false
      error.textContent = err.message
      error.hidden = false
      error.tabIndex = -1
      error.focus()
    } finally {
      form.inert = false
      restore()
      delete form.dataset.busy
    }
  }
  return form
}

function detailsDialog(kind, item, course, ui) {
  const { e } = ui
  const isCourse = kind === 'course'
  const record = item ? override(kind, item) : isCourse ? { id: uid() } :
    { id: uid(), courseId: course.id, kind: 'practice', questionCount: 0 }
  const expected = row(kind, record.id)?.version || 0
  const input = (label, name, current, attrs) =>
    '<label class="field">' + label + '<input name="' + name + '" value="' +
    e(String(current ?? '')) + '" ' + attrs + '></label>'
  const fields = input(isCourse ? 'Course title' : 'Test title', 'title', item?.title, 'required maxlength="300"') +
    (isCourse ? '<div class="grid2">' +
      input('Exam code', 'examCode', item?.examCode, 'required maxlength="64"') +
      input('Instructor (optional)', 'instructor', item?.instructor, 'maxlength="150"') +
      '</div><h3>Course defaults</h3><div class="grid2">' +
      input('Pass mark (%)', 'pass', item?.pass ?? 75, 'type="number" required min="1" max="100"') +
      input('Time limit (minutes)', 'minutes', item?.minutes ?? 90, 'type="number" required min="0" max="1440"') +
      '</div><p class="muted">Use 0 minutes for untimed tests. Changes apply to new attempts.</p>'
      : '<p class="muted">' + e(course.title) + '</p>')
  formDialog(ui, (item ? 'Edit ' : 'New ') + kind, fields, item ? 'Save changes' : 'Create ' + kind, async data => {
    const title = data.get('title').trim()
    if (!title) throw new Error('Enter a title.')
    const next = { ...record, title }
    if (isCourse) {
      const examCode = data.get('examCode').trim()
      if (!examCode) throw new Error('Enter an exam code.')
      Object.assign(next, { examCode, instructor: data.get('instructor').trim(),
        pass: Number(data.get('pass')), minutes: Number(data.get('minutes')) })
    }
    await commit(ui, kind, next, expected, item ? 'Changes saved.' : isCourse ? 'Course created.' : 'Test created.', !item)
  })
}

function picture(path) {
  return '<img class="manage-thumb" loading="lazy" ' + imageSource(path) + ' alt="Question diagram">'
}

const draft = blocks => blocks?.length ? structuredClone(blocks) : [{ text: '' }]
const nonempty = blocks => blocks.filter(b => b.text.trim() || b.images?.length)

// Maintain an ordered array rather than flattening existing code, captions and
// pictures into a textarea. Repainting one field leaves the other drafts alone.
function blockEditor(node, label, blocks, ui, canUpload = false) {
  const { e, icon } = ui
  const form = node.closest('form')
  function paint(focusIndex) {
    node.innerHTML = blocks.map((b, i) => {
      const title = e(label + (blocks.length === 1 ? '' : ' · ' + (i + 1)))
      return '<div class="manage-block" data-idx="' + i + '">' +
        '<label class="field">' + title + '<textarea rows="' + (b.code ? 6 : canUpload ? 4 : 2) +
        '">' + e(b.text) + '</textarea></label>' +
        (b.images || []).map((path, n) => '<div class="row">' + picture(path) +
          '<button type="button" class="btn small ghost" data-drop="' + n + '">Remove image</button></div>').join('') +
        '<div class="actions"><label class="muted"><input type="checkbox" ' + (b.code ? 'checked' : '') +
        '> Code</label>' + (blocks.length > 1
          ? (i ? '<button type="button" class="btn ghost small" data-up>Move up</button>' : '') +
            '<button type="button" class="btn ghost small" data-remove>Remove block</button>' : '') +
        '</div></div>'
    }).join('') + '<div class="actions"><button type="button" class="btn small ghost" data-more>' +
      icon('plus') + ' Add block</button>' + (canUpload
        ? '<button type="button" class="btn small ghost" data-upload>' + icon('image') + ' Add image</button>' +
          '<input type="file" accept="image/jpeg,image/png,image/gif,image/webp" hidden>' : '') + '</div>'
    node.querySelectorAll('[data-idx]').forEach((section, i) => {
      const b = blocks[i]
      section.querySelector('textarea').oninput = event => { b.text = event.target.value }
      section.querySelector('[type="checkbox"]').onchange = event => {
        if (event.target.checked) b.code = true
        else delete b.code
      }
      section.querySelectorAll('[data-drop]').forEach((button, n) => {
        button.onclick = () => {
          b.images.splice(n, 1)
          if (!b.images.length) delete b.images
          paint(i)
        }
      })
      const up = section.querySelector('[data-up]')
      if (up) up.onclick = () => { blocks.splice(i - 1, 0, ...blocks.splice(i, 1)); paint(i - 1) }
      const remove = section.querySelector('[data-remove]')
      if (remove) remove.onclick = () => { blocks.splice(i, 1); paint(Math.min(i, blocks.length - 1)) }
    })
    node.querySelector('[data-more]').onclick = () => {
      blocks.push({ text: '' })
      paint(blocks.length - 1)
    }
    if (focusIndex !== undefined) node.querySelector('[data-idx="' + focusIndex + '"] textarea').focus()
    if (!canUpload) return
    const picker = node.querySelector('[type="file"]')
    const addImage = node.querySelector('[data-upload]')
    addImage.onclick = () => { if (!form.dataset.busy) picker.click() }
    picker.onchange = async event => {
      const file = event.target.files[0]
      if (!file || form.dataset.busy) return
      const submit = form.querySelector('[type="submit"]')
      const restore = busyButton(addImage, 'Uploading…')
      submit.disabled = true
      form.dataset.busy = 'true'
      form.querySelector('[role="alert"]').hidden = true
      try {
        const path = await upload(file)
        blocks.push({ text: '', images: [path] })
        paint()
      } catch (err) {
        event.target.value = ''
        const alert = form.querySelector('[role="alert"]')
        alert.hidden = false
        alert.textContent = err.message
        alert.scrollIntoView({ block: 'nearest' })
      } finally {
        restore()
        delete form.dataset.busy
        submit.disabled = false
      }
    }
  }
  paint()
}

function questionDialog(q, test, list, ui) {
  const { e, icon } = ui
  const original = q ? edited(q) : { id: uid(), added: true, testId: test.id,
    number: Math.max(0, ...list.map(v => v.number || 0)) + 1 }
  const expected = q?.version || 0
  const prompt = draft(q?.prompt)
  const explanation = draft(q?.explanation)
  const optionDraft = o => ({
    body: draft(o?.body), right: !!q?.key.includes(o?.id), note: draft(q?.feedback?.[o?.id])
  })
  const opts = q ? q.options.map(optionDraft) : Array.from({ length: 4 }, () => optionDraft())
  const fields = '<label class="field">Topic<input name="topic" required maxlength="250" value="' +
    e(q?.domain || 'General') + '"></label><div data-prompt></div>' +
    '<h3>Answer choices</h3><p class="muted">Mark every correct choice. Multiple selections create a multi-answer question.</p>' +
    '<div data-options class="stack"></div><div data-explanation></div>' +
    '<p class="muted">Images can be PNG, JPEG, GIF or WebP up to 900 KB.</p>'
  const form = formDialog(ui, q ? 'Edit question' : 'New question', fields, 'Save question', async data => {
    const domain = data.get('topic').trim()
    if (!domain || !nonempty(prompt).length) throw new Error('Enter a topic and a question.')
    const key = [], feedback = {}
    const options = opts.map((o, i) => {
      const id = letter(i)
      const body = nonempty(o.body)
      if (!body.length) throw new Error('Enter a value for option ' + id + ' or remove it.')
      if (o.right) key.push(id)
      if (nonempty(o.note).length) feedback[id] = nonempty(o.note)
      return { id, body }
    })
    const signatures = options.map(o => JSON.stringify(o.body.map(b => [b.text.trim(), b.images || []])))
    if (new Set(signatures).size !== options.length) throw new Error('Each answer choice must be different.')
    if (!key.length) throw new Error('Mark at least one correct choice.')
    if (!nonempty(explanation).length && Object.keys(feedback).length !== options.length) {
      throw new Error('Add an explanation or feedback for every option.')
    }
    await commit(ui, 'question', { ...original, domain, prompt: nonempty(prompt), options, key,
      feedback, explanation: nonempty(explanation), selectCount: key.length,
      type: key.length === 1 ? 'single' : 'multiple' }, expected, 'Question saved.', !q)
  })
  blockEditor(form.querySelector('[data-prompt]'), 'Question', prompt, ui, true)
  blockEditor(form.querySelector('[data-explanation]'), 'Explanation', explanation, ui, true)
  const container = form.querySelector('[data-options]')
  function paintOptions(focusIndex) {
    container.innerHTML = opts.map((o, i) =>
      '<div class="manage-options" data-option="' + i + '"><div class="toolbar">' +
      '<label><input type="checkbox" data-right ' + (o.right ? 'checked' : '') + '> ' + letter(i) + ' is correct</label>' +
      '<button type="button" class="btn ghost small" data-delete aria-label="Remove option ' + letter(i) + '" ' + (opts.length === 2 ? 'disabled' : '') +
      '>Remove option</button></div><div data-body></div><details ' + (o.open ? 'open' : '') +
      '><summary>Option feedback' + (nonempty(o.note).length ? ' · saved text' : '') +
      '</summary><div data-note></div></details></div>').join('') +
      '<button type="button" class="btn small" data-add-option ' + (opts.length === 7 ? 'disabled' : '') + '>' +
      icon('plus') + ' Add option</button>'
    container.querySelectorAll('[data-option]').forEach((el, i) => {
      const o = opts[i]
      el.querySelector('[data-right]').onchange = event => { o.right = event.target.checked }
      el.querySelector('details').ontoggle = event => { o.open = event.target.open }
      el.querySelector('[data-delete]').onclick = () => {
        if (opts.length > 2) { opts.splice(i, 1); paintOptions(Math.min(i, opts.length - 1)) }
      }
      blockEditor(el.querySelector('[data-body]'), 'Option ' + letter(i), o.body, ui)
      blockEditor(el.querySelector('[data-note]'), 'Feedback for ' + letter(i), o.note, ui)
    })
    container.querySelector('[data-add-option]').onclick = () => {
      if (opts.length < 7) { opts.push(optionDraft()); paintOptions(opts.length - 1) }
    }
    if (focusIndex !== undefined) container.querySelector('[data-option="' + focusIndex + '"] [data-body] textarea').focus()
  }
  paintOptions()
}

// Built-in questions have an original (v0). A custom question begins at v1.
const hasHistory = q => q.version > (q.added ? 1 : 0)

async function previewDialog(q, test, ui, current) {
  const { e } = ui
  let revisions = [{ version:q.version, value:q }]
  if (hasHistory(q)) {
    revisions = (await json('/api/versions/question/' + q.id)).records.filter(r => r.value)
    if (!current()) return
    if (!revisions.length || revisions[0].version !== q.version) throw new Error('Refresh to load the latest version.')
    if (!q.added) {
      const original = (await questions(test, true, true)).find(item => item.id === q.id)
      if (original) revisions.push({ version: 0, value: original })
    }
  }
  if (!current()) return
  const history = revisions.length > 1
  const dialog = ui.modal('<div class="stack manage-dialog">' +
    '<div class="dialog-heading">' +
    '<h2 id="editor-heading" class="grow">' + (history ? 'Question history' : 'Question preview') + '</h2>' +
    '<button type="button" class="btn small" data-done>Close</button></div>' +
    (history ? '<label class="field">Version<select>' + revisions.map((r, i) =>
      '<option value="' + i + '">' + (r.version ? 'Version ' + r.version + ' · ' +
        e(new Date(r.updatedAt).toLocaleString()) : 'Original') + (i ? '' : ' · Current') +
        (r.value.hidden ? ' · Archived' : '') + '</option>').join('') + '</select></label>' : '') +
    '<div data-preview></div>' +
    (history ? '<p class="muted">Restoring creates a new version. Previous attempts keep their original questions.</p>' +
      '<div class="actions"><button class="btn primary" data-restore>Restore version</button></div>' : '') + '</div>')
  const select = dialog.querySelector('select')
  const content = dialog.querySelector('.manage-dialog')
  bindEditor(dialog, content)
  const restore = dialog.querySelector('[data-restore]')
  const blocks = items => (items || []).map(b =>
    (b.code ? '<pre>' + e(b.text) + '</pre>' : '<p>' + e(b.text) + '</p>') +
    (b.images || []).map(picture).join('')).join('')
  const show = () => {
    const item = revisions[Number(select?.value ?? 0)].value
    dialog.querySelector('[data-preview]').innerHTML = '<span class="pill">' + e(item.domain) + '</span>' +
      blocks(item.prompt) + item.options.map(o => '<div class="manage-block"><strong>' +
        e(o.id) + (item.key.includes(o.id) ? ' · Correct' : '') + '</strong>' + blocks(o.body) +
        '<div class="muted">' + blocks(item.feedback?.[o.id]) + '</div></div>').join('') + blocks(item.explanation)
    if (restore) restore.disabled = select.value === '0'
  }
  show()
  dialog.querySelector('[data-done]').onclick = () => ui.close()
  if (!history) return
  select.onchange = show
  restore.onclick = async () => {
    const reset = busyButton(restore, 'Restoring…')
    select.disabled = true
    content.inert = true
    try {
      const item = revisions[Number(select.value)].value
      await commit(ui, 'question', { ...edited(item), hidden: !!q.hidden }, q.version, 'Version restored.')
    } catch (err) { ui.toast(err.message) }
    finally { reset(); select.disabled = false; content.inert = false }
  }
}

export async function manage(root, ui) {
  const { e, icon } = ui
  const library = courses(true)
  const course = library.find(c => c.id === view.courseId)
  const test = course?.tests.find(t => t.id === view.testId)
  const list = test ? await questions(test, true) : course ? course.tests : library
  const kind = test ? 'question' : course ? 'test' : 'course'
  const seenVersions = new Map(list.map(item => [item.id, row(kind, item.id)?.version || 0]))
  const heading = test?.title || course?.title || 'Courses'
  const archived = list.filter(item => item.hidden).length
  const button = (key, image, label, style = '', title = '') =>
    '<button type="button" class="btn ' + style + '" data-manage="' + key + '" aria-label="' +
    e(title || label) + '" title="' + e(title || label) + '">' + (image ? icon(image) : '') +
    (label ? ' ' + e(label) : '') + '</button>'
  root.innerHTML = '<div class="stack course-manager">' +
    (course ? '<div class="actions">' + button('back', 'back', test ? 'Tests' : 'Courses', 'ghost small') +
      (test ? '<span class="muted">' + e(course.title) + '</span>' : '') + '</div>' : '') +
    '<div class="toolbar"><h2 data-manager-heading tabindex="-1">' + e(heading) + '</h2>' + button('create', 'plus', 'New ' + kind, 'primary') +
    '</div><div class="toolbar"><label class="field"><input type="search" aria-label="Search ' + kind +
    's" placeholder="Search ' + kind + 's" value="' + e(view.search) + '"></label><div class="actions">' +
    button('active', '', 'Active (' + (list.length - archived) + ')', view.archived ? 'ghost small' : 'small') +
    button('archived', '', 'Archived (' + archived + ')', view.archived ? 'small' : 'ghost small') +
    '</div></div><div class="panel" data-list tabindex="-1" role="region"></div><div class="toolbar" data-pages></div></div>'
  const titleOf = item => test ? (text(item.prompt) || 'Image question') : item.title
  const subtitle = item => test ? [item.domain, item.key.length === 1 ? 'Single answer' : item.key.length + ' answers'] :
    course ? [item.questionCount + ' questions', item.kind === 'diagnostic' ? 'Diagnostic' : 'Practice test'] :
      [item.examCode, item.instructor, item.tests.filter(t => !t.hidden).length + ' tests']
  const pageSize = 15
  function draw() {
    const needle = view.search.trim().toLowerCase()
    const items = list.filter(item => !!item.hidden === view.archived &&
      [titleOf(item), ...subtitle(item)].join(' ').toLowerCase().includes(needle))
    const lastPage = Math.max(0, Math.ceil(items.length / pageSize) - 1)
    view.page = Math.max(0, Math.min(lastPage, view.page))
    const region = root.querySelector('[data-list]')
    region.setAttribute('aria-label', heading + ', page ' + (view.page + 1) + ' of ' + (lastPage + 1))
    region.innerHTML = items.slice(view.page * pageSize, (view.page + 1) * pageSize)
      .map(item => {
        const title = titleOf(item)
        const name = test ? item.number + '. ' + (title.length > 160 ? title.slice(0, 157) + '…' : title) : title
        const actions = view.archived ? button('recover', 'back', 'Restore', 'small') :
          (!course && !view.archived ? button('reorder', '', 'Move', 'small') : '') +
          (!test ? button('open', 'chevron', course ? 'Questions' : 'Tests', 'small') : '') +
          button('edit', 'edit', 'Edit', 'small') +
          button('archive', 'trash', '', 'ghost small', 'Archive ' + kind)
        return '<div class="list-row" data-item="' + e(item.id) + '"><div class="grow"><strong>' + e(name) +
          '</strong><div class="muted">' + e(subtitle(item).filter(Boolean).join(' · ')) +
          '</div></div><div class="actions">' +
          (test ? hasHistory(item) ? button('history', 'history', '', 'ghost small', 'Version history') :
            button('preview', '', 'Preview', 'ghost small') : '') +
          (!course && !view.archived && item.tests.some(t => !t.hidden && t.questionCount)
            ? button('practice', 'book', 'Practice', 'ghost small') : '') + actions + '</div></div>'
      }).join('') || '<p class="muted">No ' + (view.archived ? 'archived ' : '') + kind + 's' +
      (needle ? ' match your search.' : ' here yet.') + '</p>'
    root.querySelector('[data-pages]').innerHTML = lastPage ?
      '<span class="muted">Page ' + (view.page + 1) + ' of ' + (lastPage + 1) + '</span><div class="actions">' +
      (view.page ? button('prev', 'back', 'Previous', 'small') : '') +
      (view.page < lastPage ? button('next', 'chevron', 'Next', 'small') : '') + '</div>' : ''
  }
  draw()
  root.querySelector('[type="search"]').oninput = event => {
    view.search = event.target.value
    view.page = 0
    draw()
  }
  async function navigate(courseId, testId, archived = false) {
    Object.assign(view, { courseId, testId, archived, search: '', page: 0 })
    await ui.rerender()
    const title = document.querySelector('[data-manager-heading]')
    title?.focus({preventScroll:true})
    if (title) window.scrollTo(0,0)
  }
  let action = 0
  root.onclick = async event => {
    const target = event.target.closest('[data-manage]')
    if (!target || target.disabled) return
    const request = ++action
    const command = target.dataset.manage
    const item = list.find(x => x.id === target.closest('[data-item]')?.dataset.item)
    let restore
    try {
      if (item && seenVersions.get(item.id) !== (row(kind, item.id)?.version || 0)) {
        await ui.rerender()
        ui.toast('An edit from another session was loaded. Check the latest version before continuing.')
        return
      }
      if (command === 'prev' || command === 'next') {
        view.page += command === 'prev' ? -1 : 1
        draw()
        const region = root.querySelector('[data-list]')
        region.focus({preventScroll:true})
        region.scrollIntoView({block:'start'})
        return
      }
      if (command === 'back') return await navigate(test ? course.id : null, null)
      if (command === 'active' || command === 'archived') return await navigate(course?.id, test?.id, command === 'archived')
      if (command === 'open') {
        restore = busyButton(target, 'Opening…')
        return await navigate(course?.id || item.id, course ? item.id : null)
      }
      if (command === 'practice') return await ui.go('practice', { courseId: item.id })
      if (command === 'reorder') {
        const active = library.filter(c=>!c.hidden)
        const fields='<label class="field">Place this course at position<select name="rank">'+active.map((c,i)=>
          '<option value="'+i+'" '+(c.id===item.id?'selected':'')+'>'+ (i+1) +' · '+e(c.title)+'</option>').join('')+'</select></label>'
        formDialog(ui,'Move course',fields,'Save order',async data=>{
          const ids=active.map(c=>c.id).filter(id=>id!==item.id)
          ids.splice(Number(data.get('rank')),0,item.id)
          await put('profile','course-order',{ids})
          ui.close();await ui.rerender()
        })
        return
      }
      if (command === 'edit' || command === 'create') {
        if (test) questionDialog(item, test, list, ui)
        else detailsDialog(kind, item, course, ui)
      }
      if (command === 'history' || command === 'preview') {
        if (hasHistory(item)) restore = busyButton(target, 'Opening…')
        return await previewDialog(item, test, ui, () => request === action && target.isConnected)
      }
      if (command === 'archive' || command === 'recover') {
        const expected = row(kind, item.id)?.version || 0
        const hide = command === 'archive'
        if (hide && !await ui.confirm('Archive this ' + kind + '?',
          'It will be hidden from new study sessions. You can restore it from Archived. Saved attempts stay available.', 'Archive')) return
        restore = busyButton(target, hide ? 'Archiving…' : 'Restoring…')
        await commit(ui, kind, { ...override(kind, item), hidden: hide }, expected, hide ? 'Archived.' : 'Restored.')
      }
    } catch (err) { ui.toast(err.message) }
    finally { restore?.() }
  }
}
