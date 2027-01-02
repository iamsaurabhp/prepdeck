import { score } from '../web/engine.js'
import { gradingLibrary } from './sharing.js'

// Compiled from the immutable bank at build time. One private asset per
// course is sufficient for a mixed exam, irrespective of the number of tests.
async function gradingIndex(env, origin, view) {
  const course = view.courses[0]
  if (!course.tests.some(t => t.questionsFile)) return {}
  if (!/^[a-z0-9-]+$/.test(course.id)) throw new Error('Unexpected course path')
  const response = await env.ASSETS.fetch(new Request(origin + '/bank/grading/' + course.id + '.json',
    { redirect: 'manual' }))
  if (response.status !== 200) throw new Error('Grading data unavailable')
  const data = await response.json()
  if (data?.courseId !== course.id || !data.questions) throw new Error('Invalid grading data')
  return data.questions
}

const matches = (a, b) => Object.keys(a).length === Object.keys(b).length &&
  Object.keys(a).every(k => Object.hasOwn(b, k) && a[k] === b[k])

function sameSession(a, b) {
  // The original time limit and policy stay fixed. Offline saves can combine
  // several pause/resume cycles, so compare cumulative time, not event count.
  return ['id','mode','courseId','testId','createdAt','deadline','pass','examCode','title'].every(k => a[k] === b[k]) &&
    a.timing?.overtime === b.timing?.overtime && a.timing?.canPause === b.timing?.canPause &&
    (a.timing?.pausedMs ?? 0) >= (b.timing?.pausedMs ?? 0) &&
    a.ids.length === b.ids.length && a.ids.every((id, i) => id === b.ids[i]) && matches(a.revisions, b.revisions)
}

function validReferences(a) {
  const ids = new Set(a.ids)
  if (ids.size !== a.ids.length || a.ids.some(id => !id || id in Object.prototype)) return false
  for (const keys of [a.checked, a.flagged, Object.keys(a.answers), Object.keys(a.revisions)]) {
    if (keys.length > ids.size || new Set(keys).size !== keys.length || !keys.every(id => ids.has(id))) return false
  }
  return Object.values(a.revisions).every(v => Number.isSafeInteger(v) && v > 0) &&
    Object.values(a.answers).every(picks => picks.length <= 26 && new Set(picks).size === picks.length)
}

// Only existing attempts can be bound to an older edit. The student's
// revision map has already been compared with the server's saved snapshot.
async function pinnedEdits(env, view, a, existing) {
  const active = new Map(view.sharedRecords.map(row => [row.id, row]))
  const older = []
  for (const [id, version] of Object.entries(a.revisions)) {
    const current = active.get(id)
    if (!current || version > current.version) return null
    if (version === current.version) continue
    if (!existing) return null
    older.push([id, version])
  }
  if (older.length) {
    const { results } = await env.DB.prepare(
      "SELECT v.id,v.version,v.payload FROM json_each(?) r JOIN app_versions v " +
      "ON v.user_id=? AND v.kind='question' AND v.id=json_extract(r.value,'$[0]') " +
      "AND v.version=json_extract(r.value,'$[1]') WHERE v.payload IS NOT NULL"
    ).bind(JSON.stringify(older), String(env.GITHUB_OWNER_ID)).all()
    if (results.length !== older.length) return null
    for (const row of results) {
      const value = JSON.parse(row.payload)
      if (value.id !== row.id || value.hidden || value.testId !== active.get(row.id)?.value.testId) return null
      active.set(row.id, { version: row.version, value })
    }
  }
  return active
}

function sameScore(posted, graded) {
  const totals = ['correct','wrong','skipped','total']
  return totals.every(key => posted[key] === graded[key]) && matches(posted.outcomes, graded.outcomes) &&
    Object.keys(posted.byTopic).length === Object.keys(graded.byTopic).length &&
    Object.entries(graded.byTopic).every(([topic, counts]) => Object.hasOwn(posted.byTopic, topic) &&
      posted.byTopic[topic]?.total === counts.total && posted.byTopic[topic]?.correct === counts.correct)
}

// Called after shape and course permission checks. Optimistic version checks
// at the write boundary ensure that the saved attempt cannot change underneath us.
export async function verifyAttempt(env, origin, student, a, existing) {
  if (!validReferences(a) || a.imported) return false
  if (existing) {
    if (existing.score || !sameSession(a, existing)) return false
    // Ordinary autosaves never fetch bank data or read owner revisions.
    if (!a.score) return true
  }
  const view = await gradingLibrary(env, origin, student, a)
  if (!view) return false
  const edits = await pinnedEdits(env, view, a, existing)
  if (!edits) return false
  const index = await gradingIndex(env, origin, view)
  const questions = []
  for (const id of a.ids) {
    const revision = a.revisions[id]
    const edit = edits.get(id)
    let testId, domain, key, options
    if (revision) {
      const q = edit.value
      testId = q.testId
      domain = q.domain
      key = q.key
      options = q.options.map(o => o.id)
    } else {
      // An attempt started on the original question keeps its original key
      // if the administrator later edits it. New sessions must pin the edit.
      if ((!existing && edit) || !Object.hasOwn(index, id)) return false
      ;[testId, domain, key, options] = index[id]
      if (!view.tests.get(testId)?.questionsFile) return false
    }
    if (!view.tests.has(testId) || (a.testId != null && a.testId !== testId) ||
        view.archived.get(testId)?.has(id)) return false
    const picks = a.answers[id] || []
    if (!key.length || picks.length > key.length || !picks.every(p => options.includes(p))) return false
    questions.push({ id, domain, key })
  }
  if (a.score) {
    const computed = score(questions, a.answers)
    if (!sameScore(a.score, computed)) return false
    a.score = computed
  }
  return true
}
