import { baseCatalog } from './sharing.js'
import { parseTestFile } from './bank-paths.js'

// New records use a namespace distinct from every ID in the immutable bank.
// Older custom IDs are valid only when the owner already has that record.
const generated = /^user-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const owner = env => String(env.GITHUB_OWNER_ID)
const uploadPrefix = '/api/images/'

async function saved(env, kind, id) {
  const row = await env.DB.prepare(
    'SELECT payload FROM app_records WHERE user_id=? AND kind=? AND id=? AND payload IS NOT NULL'
  ).bind(owner(env), kind, id).first()
  return row ? JSON.parse(row.payload) : null
}

async function coursesExist(env, catalog, ids) {
  const custom = new Set(ids)
  for (const course of catalog.courses) custom.delete(course.id)
  if (!custom.size) return true
  const { results } = await env.DB.prepare(
    "SELECT id,payload FROM app_records WHERE user_id=? AND kind='course' " +
    'AND id IN (SELECT value FROM json_each(?)) AND payload IS NOT NULL'
  ).bind(owner(env), JSON.stringify([...custom])).all()
  return results.length === custom.size && results.every(row => {
    const course = JSON.parse(row.payload)
    return course?.id === row.id && !!course.title
  })
}

function images(question, solution) {
  const groups = [question.prompt, ...question.options.map(o => o.body),
    solution.explanation, ...Object.values(solution.optionFeedback ?? solution.feedback ?? {})]
  return new Set(groups.flatMap(list => (list || []).flatMap(b => b.images || [])))
}

async function uploadsExist(env, ids) {
  if (!ids.length) return true
  // Verify all UUIDs in one indexed query without loading the image blobs.
  const row = await env.DB.prepare(
    'SELECT count(*) AS n FROM app_images WHERE user_id=? AND id IN (SELECT value FROM json_each(?))'
  ).bind(owner(env), JSON.stringify(ids)).first()
  return row.n === ids.length
}

async function source(env, origin, course, test, key) {
  const path = test[key + 'File']
  const file = parseTestFile(path)
  if (!file || file.key !== key || file.courseId !== course.id) return null
  const response = await env.ASSETS.fetch(new Request(origin + '/bank/' + path, { redirect: 'manual' }))
  if (response.status !== 200) return null
  const data = await response.json()
  return data?.testId === test.id && Array.isArray(data[key]) ? data[key] : null
}

async function originalQuestion(env, origin, course, test, q, diagrams) {
  const questions = await source(env, origin, course, test, 'questions')
  const original = questions?.find(item => item.id === q.id)
  if (!original || original.contentId !== q.contentId || original.number !== q.number) return false
  if (!diagrams.length) return true

  // Student access to static diagrams is tied to the source question. Only
  // retain its own diagrams, including those in answer feedback. Check this
  // before making HEAD requests so clients cannot request arbitrary assets.
  const solutions = await source(env, origin, course, test, 'solutions')
  const solution = solutions?.find(item => item.questionId === q.id)
  if (!solution) return false
  const allowed = images(original, solution)
  if (!diagrams.every(path => allowed.has(path))) return false
  const checks = await Promise.all(diagrams.map(path => env.ASSETS.fetch(
    new Request(origin + '/bank/' + path, { method: 'HEAD', redirect: 'manual' })
  )))
  return checks.every(response => response.status === 200)
}

// Called after validContent. Archived parents still exist and may be restored.
// No paths or parent links from an incoming edit can substitute for the catalog.
export async function validTarget(env, origin, kind, id, value) {
  const catalog = await baseCatalog(env, origin)
  if (kind === 'profile') return id === 'course-order' && coursesExist(env, catalog, value.ids)
  if (kind === 'course') {
    if (catalog.courses.some(c => c.id === id)) return true
    if (!value.title) return false
    const current = await saved(env, kind, id)
    return current ? current.id === id : generated.test(id) && !value.hidden
  }
  if (kind !== 'test' && kind !== 'question') return false
  const testId = kind === 'test' ? id : value.testId
  const course = catalog.courses.find(c => c.tests.some(t => t.id === testId))
  const test = course?.tests.find(t => t.id === testId)
  if (kind === 'test') {
    if (test) return value.courseId === course.id && value.kind === undefined && value.questionCount === undefined
    if (!value.title || !await coursesExist(env, catalog, [value.courseId])) return false
    const current = await saved(env, kind, id)
    if (current) return current.id === id && current.courseId === value.courseId && current.kind === value.kind
    return generated.test(id) && !value.hidden && value.kind === 'practice' && value.questionCount === 0
  }

  const paths = [...images(value, value)]
  const diagrams = paths.filter(path => path.startsWith('images/'))
  const uploads = paths.filter(path => path.startsWith(uploadPrefix)).map(path => path.slice(uploadPrefix.length))
  if (value.added) {
    if (diagrams.length) return false
    const current = await saved(env, kind, id)
    if (current) {
      if (current.id !== id || !current.added || current.testId !== testId || current.number !== value.number) return false
    } else if (!generated.test(id) || value.hidden) return false
    if (!test) {
      const parent = await saved(env, 'test', testId)
      if (!parent || parent.id !== testId || !parent.title ||
          !await coursesExist(env, catalog, [parent.courseId])) return false
    }
  } else if (!test || !await originalQuestion(env, origin, course, test, value, diagrams)) return false
  return uploadsExist(env, uploads)
}
