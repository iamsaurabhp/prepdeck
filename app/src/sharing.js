import { api } from './api.js'

const missing = () => Response.json({ error: 'File not found.' }, { status: 404 })
const denied = () => Response.json({ error: 'Course editing permission required.' }, { status: 403 })
const name = /^[a-zA-Z0-9_.:-]{1,200}$/
const upload = /^\/api\/images\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const diagram = /^images\/[0-9a-f]{64}\.(?:png|jpg|webp|gif)$/
const text = value => typeof value === 'string' ? value : ''
const grants = user => new Set(user?.role === 'student' && Array.isArray(user.courseIds)
  ? user.courseIds.filter(id => typeof id === 'string' && name.test(id)) : [])
const json = (request, body) => request.method === 'HEAD'
  ? new Response(null, { headers: { 'Content-Type': 'application/json' } }) : Response.json(body)

// Read static metadata with no user-supplied headers, path components or redirects.
// Keep only parsed, immutable deployment data. Never cache grants or D1 content.
const catalogs = new WeakMap()
async function metadata(env, origin, path) {
  const response = await env.ASSETS.fetch(new Request(origin + '/bank/' + path, { redirect: 'manual' }))
  if (response.status !== 200) throw new Error('Bank metadata unavailable')
  return response.json()
}

export async function baseCatalog(env, origin) {
  let catalog = catalogs.get(env.ASSETS)
  if (!catalog) {
    catalog = await metadata(env, origin, 'catalog.json')
    if (!Array.isArray(catalog?.courses)) throw new Error('Invalid bank catalog')
    catalogs.set(env.ASSETS, catalog)
  }
  return catalog
}

function metadataForCourse(id, edit, base) {
  return {
    id, title: text(edit?.title ?? base?.title), examCode: text(edit?.examCode ?? base?.examCode),
    instructor: text(edit?.instructor ?? base?.instructor)
  }
}

async function overrides(env, mode, selected) {
  // Index by user_id and kind. Student records cannot create grants, masquerade
  // as owner edits or supply a path to a file from another course.
  const conditions = mode === 'listing' ? "kind IN ('course','test')"
    : mode === 'grading' ? "(kind IN ('course','test') OR (kind='question' AND id IN (SELECT value FROM json_each(?))))"
    : mode === 'static' ? "(kind IN ('course','test') OR (kind='question' AND json_extract(payload,'$.hidden')))"
    : "kind IN ('course','test','question')"
  const { results } = await env.DB.prepare(
    'SELECT kind,id,payload,version,updated_at FROM app_records WHERE user_id=? AND ' +
    conditions + ' AND payload IS NOT NULL'
  ).bind(String(env.GITHUB_OWNER_ID), ...(mode === 'grading' ? [JSON.stringify(selected)] : [])).all()
  const courses = new Map(), tests = new Map(), questions = []
  for (const row of results) {
    const data = JSON.parse(row.payload)
    if (row.kind === 'course') courses.set(row.id, data)
    if (row.kind === 'test') tests.set(row.id, data)
    if (row.kind === 'question') questions.push({ row, data })
  }
  return { courses, tests, questions }
}

// Build a fresh view for each request. Only the original catalog determines
// static paths or the relationship between a built-in test and its course.
async function library(env, origin, allowed, mode, selected) {
  const [catalog, edits] = await Promise.all([baseCatalog(env, origin), overrides(env, mode, selected)])
  const visible = new Map(), tests = new Map(), builtIn = new Set()
  function addCourse(id, base) {
    const edit = edits.courses.get(id)
    if ((allowed && !allowed.has(id)) || edit?.hidden || base?.hidden || visible.has(id)) return
    const course = { ...metadataForCourse(id, edit, base), tests: [] }
    if (Number.isSafeInteger(edit?.pass)) course.pass = edit.pass
    if (Number.isSafeInteger(edit?.minutes)) course.minutes = edit.minutes
    visible.set(id, course)
    for (const test of base?.tests ?? []) {
      const change = edits.tests.get(test.id)
      if (change?.hidden || test.hidden) continue
      const { id: testId, number, kind, questionCount, questionsFile, solutionsFile } = test
      if (!questionsFile?.startsWith('questions/' + id + '/') ||
          !solutionsFile?.startsWith('solutions/' + id + '/')) continue
      const entry = { id: testId, title: text(change?.title ?? test.title), number, kind,
        questionCount, questionsFile, solutionsFile }
      course.tests.push(entry)
      tests.set(testId, entry)
    }
  }
  for (const course of catalog.courses) {
    for (const test of course.tests) builtIn.add(test.id)
    addCourse(course.id, course)
  }
  for (const [id, edit] of edits.courses) if (edit.id === id && edit.title) addCourse(id)
  for (const [id, edit] of edits.tests) {
    const course = visible.get(edit.courseId)
    if (builtIn.has(id) || !course || edit.id !== id || edit.hidden) continue
    const entry = { id, title: text(edit.title), questionCount: 0,
      kind: edit.kind === 'diagnostic' ? 'diagnostic' : 'practice' }
    course.tests.push(entry)
    tests.set(id, entry)
  }
  const archived = new Map(), sharedRecords = []
  for (const { row, data } of edits.questions) {
    const test = tests.get(data.testId)
    if (!test || data.id !== row.id) continue
    if (data.hidden) {
      if (!archived.has(test.id)) archived.set(test.id, new Set())
      archived.get(test.id).add(row.id)
      if (!data.added) test.questionCount = Math.max(0, test.questionCount - 1)
    } else sharedRecords.push(question(row, data))
  }
  return { courses: [...visible.values()], tests, archived, sharedRecords, schemaVersion: catalog.schemaVersion }
}

// Explicitly project fields. Personal annotations and unrelated owner data
// must never become student records via imported or hand-edited metadata.
const blocks = input => Array.isArray(input) ? input.map(b => ({
  text: text(b?.text), ...(b?.code ? { code: true } : {}),
  ...(Array.isArray(b?.images) ? { images: b.images.filter(path =>
    typeof path === 'string' && (diagram.test(path) || upload.test(path))) } : {})
})) : []

function question(row, data) {
  const options = Array.isArray(data.options) ? data.options.map(o => ({ id: text(o.id), body: blocks(o.body) })) : []
  const feedback = Object.fromEntries(options.filter(o => data.feedback?.[o.id])
    .map(o => [o.id, blocks(data.feedback[o.id])]))
  return { kind: 'question', id: row.id, version: row.version, updatedAt: row.updated_at, value: {
    id: row.id, testId: data.testId, added: !!data.added, number: Number(data.number) || 0,
    contentId: text(data.contentId), type: text(data.type), selectCount: Number(data.selectCount) || 0,
    domain: text(data.domain), prompt: blocks(data.prompt), explanation: blocks(data.explanation),
    key: Array.isArray(data.key) ? data.key.map(text) : [], options, feedback
  } }
}

export async function availableCourses(env, origin) {
  const view = await library(env, origin, null, 'listing')
  return view.courses.map(c => metadataForCourse(c.id, null, c))
}

// Reuse the same grant and archive rules for grading as for studying.
export async function gradingLibrary(env, origin, student, attempt) {
  if (!student.access?.permissions?.editCourses && !grants(student).has(attempt.courseId)) return null
  const view = await library(env, origin, new Set([attempt.courseId]), 'grading', attempt.ids)
  if (!view.courses.length || (attempt.testId != null && !view.tests.has(attempt.testId))) return null
  return view
}

export async function studentBank(request, env, url, student, asset) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return denied()
  const allowed = grants(student)
  if (url.pathname === '/bank/catalog.json') {
    if (!allowed.size) return json(request, { courses: [], counts: { courses: 0, tests: 0 }, sharedRecords: [] })
    const { schemaVersion, courses, tests, sharedRecords } = await library(env, url.origin, allowed, 'full')
    return json(request, { schemaVersion, courses, counts: { courses: courses.length, tests: tests.size }, sharedRecords })
  }
  if (!allowed.size || !url.pathname.startsWith('/bank/')) return missing()
  const path = url.pathname.slice(6)
  const testFile = /^(questions|solutions)\/([a-z0-9-]+)\/\d{2,}\.json$/.exec(path)
  if (testFile && allowed.has(testFile[2])) {
    const view = await library(env, url.origin, allowed, 'static')
    const key = testFile[1]
    const test = [...view.tests.values()].find(t => t[key + 'File'] === path)
    if (!test) return missing()
    const response = await asset(env, request, url)
    const hidden = view.archived.get(test.id)
    if (!hidden || request.method === 'HEAD' || !response.ok) return response
    const file = await response.json()
    file[key] = file[key].filter(item => !hidden.has(key === 'questions' ? item.id : item.questionId))
    return Response.json(file)
  }
  if (diagram.test(path)) {
    const [index, view] = await Promise.all([
      metadata(env, url.origin, 'access/' + path.slice(7, 9) + '.json'), library(env, url.origin, allowed, 'static')
    ])
    // A hash alone is never sufficient permission. A shared diagram is
    // readable while at least one of its source questions is still visible.
    if (index[path]?.some(([qid, tid]) => view.tests.get(tid)?.questionsFile && !view.archived.get(tid)?.has(qid))) {
      return asset(env, request, url)
    }
  }
  return missing()
}

function hasImage(record, target) {
  const q = record.value
  const groups = [q.prompt, q.explanation, ...q.options.map(o => o.body), ...Object.values(q.feedback)]
  return groups.some(list => list.some(b => b.images?.includes(target)))
}

// Only a revision actually referenced in this student's attempts can be
// reviewed, and only while its current question and test remain assigned.
// Never trust an attempt's claimed course or a client-supplied owner ID.
async function prior(env, student, view, id) {
  const { results } = await env.DB.prepare(
    "SELECT DISTINCT v.id,v.payload,v.version,v.updated_at,json_extract(a.payload,'$.courseId') AS course_id FROM app_records a " +
    "JOIN json_each(a.payload,'$.revisions') q " +
    "JOIN app_versions v ON v.user_id=? AND v.kind='question' AND v.id=q.key AND v.version=q.value " +
    "WHERE a.user_id=? AND a.kind='attempt' AND a.payload IS NOT NULL AND v.payload IS NOT NULL " +
    "AND q.type='integer' AND EXISTS (SELECT 1 FROM json_each(a.payload,'$.ids') i WHERE i.value=q.key) " +
    "AND (json_extract(a.payload,'$.testId') IS NULL OR json_extract(a.payload,'$.testId')=json_extract(v.payload,'$.testId')) " +
    (id ? 'AND v.id=? ' : '') + 'ORDER BY v.version DESC'
  ).bind(String(env.GITHUB_OWNER_ID), student.id, ...(id ? [id] : [])).all()
  const active = new Map(view.sharedRecords.map(r => [r.id, r]))
  const courses = new Map(view.courses.flatMap(c => c.tests.map(t => [t.id, c.id])))
  const output = []
  for (const row of results) {
    const latest = active.get(row.id)
    if (!latest || latest.version <= row.version || courses.get(latest.value.testId) !== row.course_id) continue
    const q = JSON.parse(row.payload)
    if (q.id === row.id && !q.hidden && q.testId === latest.value.testId) output.push(question(row, q))
  }
  return output
}

export async function studentShared(request, env, url, student) {
  if (request.method !== 'GET') return denied()
  const allowed = grants(student)
  const image = upload.test(url.pathname)
  const revision = /^\/api\/versions\/question\/([a-zA-Z0-9_.:-]{1,200})$/.exec(url.pathname)
  if (!allowed.size || !(image || revision)) return missing()
  const view = await library(env, url.origin, allowed, 'full')
  const { sharedRecords } = view
  if (revision) {
    const current = sharedRecords.find(r => r.id === revision[1])
    if (!current) return missing()
    const older = await prior(env, student, view, current.id)
    return Response.json({ records: [current, ...older] })
  }
  const references = r => hasImage(r, url.pathname)
  if (sharedRecords.some(references) ||
    (sharedRecords.length && (await prior(env, student, view)).some(references))) {
    // Only a validated, referenced image UUID can reach the owner's image
    // handler. No caller-controlled body, role or origin override gets forwarded.
    return api(new Request(url.origin + url.pathname), env, String(env.GITHUB_OWNER_ID))
  }
  return missing()
}
