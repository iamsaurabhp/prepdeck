// Accept only the fields emitted by the content editor. The API separately
// checks the caller's role, the record's identity and its parent in the bank.
const diagram = /^images\/[a-f0-9]{64}\.(png|jpg|gif|webp)$/
const upload = /^\/api\/images\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const image = path => typeof path === 'string' && (diagram.test(path) || upload.test(path))
const identifier = id => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(id) &&
  id !== '.' && id !== '..' && id !== 'prototype' && !(id in Object.prototype)
const text = (v, max) => typeof v === 'string' && v.length <= max && v.trim().length > 0
const integer = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max
const optionalFlag = v => v === undefined || typeof v === 'boolean'

function fields(v, names) {
  return v !== null && typeof v === 'object' && !Array.isArray(v) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(v)) &&
    Object.keys(v).every(k => names.includes(k))
}

function course(v) {
  // Archiving an unedited built-in item writes a visibility override only.
  if (fields(v, ['id', 'hidden'])) return typeof v.hidden === 'boolean'
  return fields(v, ['id', 'hidden', 'title', 'examCode', 'instructor', 'pass', 'minutes']) &&
    text(v.title, 300) && text(v.examCode, 64) &&
    typeof v.instructor === 'string' && v.instructor.length <= 150 &&
    integer(v.pass, 1, 100) && integer(v.minutes, 0, 1440)
}

function practiceTest(v) {
  if (!identifier(v.courseId)) return false
  if (fields(v, ['id', 'courseId', 'hidden'])) return typeof v.hidden === 'boolean'
  if (!text(v.title, 300)) return false
  if (fields(v, ['id', 'courseId', 'hidden', 'title'])) return true
  return fields(v, ['id', 'courseId', 'hidden', 'title', 'kind', 'questionCount']) &&
    ['practice', 'diagnostic'].includes(v.kind) && v.questionCount === 0
}

function span(v) {
  return fields(v, ['tag', 'start', 'end']) && ['strong', 'em', 'code'].includes(v.tag) &&
    Number.isSafeInteger(v.start) && v.start >= 0 && Number.isSafeInteger(v.end) && v.end > v.start
}

function blocks(list, allowEmpty = false) {
  return Array.isArray(list) && (allowEmpty || list.length > 0) && list.every(b =>
    fields(b, ['text', 'code', 'images', 'spans']) && typeof b.text === 'string' &&
    optionalFlag(b.code) && (b.images === undefined || (Array.isArray(b.images) && b.images.every(image))) &&
    (b.spans === undefined || (Array.isArray(b.spans) && b.spans.every(span))) &&
    (b.text.trim().length > 0 || b.images?.length > 0))
}

function question(q) {
  if (!fields(q, ['id', 'hidden', 'added', 'contentId', 'testId', 'number', 'domain',
    'prompt', 'options', 'key', 'type', 'selectCount', 'feedback', 'explanation'])) return false
  if (!identifier(q.testId) || !integer(q.number, 1, Number.MAX_SAFE_INTEGER) ||
      !text(q.domain, 250) || !blocks(q.prompt) || !blocks(q.explanation, true)) return false
  if (!optionalFlag(q.added)) return false
  if (q.added ? q.contentId !== undefined :
    typeof q.contentId !== 'string' || !/^[a-f0-9]{64}$/.test(q.contentId)) return false

  if (!Array.isArray(q.options) || !integer(q.options.length, 2, 7)) return false
  const letters = 'ABCDEFG'.slice(0, q.options.length).split('')
  if (!q.options.every((o, i) =>
    fields(o, ['id', 'body']) && o.id === letters[i] && blocks(o.body))) return false
  if (!Array.isArray(q.key) || !integer(q.key.length, 1, letters.length) ||
      new Set(q.key).size !== q.key.length || !q.key.every(k => letters.includes(k)) ||
      q.selectCount !== q.key.length || q.type !== (q.key.length === 1 ? 'single' : 'multiple')) return false
  if (!fields(q.feedback, letters) || !Object.values(q.feedback).every(list => blocks(list)) ||
      (!q.explanation.length && Object.keys(q.feedback).length !== letters.length)) return false

  // Some original questions have repeated choices. Preserve those when
  // archiving or restoring an existing version, without allowing them on adds.
  if (!q.added && typeof q.hidden === 'boolean') return true
  const signatures = q.options.map(o => JSON.stringify(o.body.map(b => [b.text.trim(), b.images || []])))
  return new Set(signatures).size === letters.length
}

export function validContent(kind, id, value) {
  if (kind === 'profile') {
    return id === 'course-order' && fields(value, ['ids']) && Array.isArray(value.ids) &&
      value.ids.every(identifier) && new Set(value.ids).size === value.ids.length
  }
  if (!identifier(id) || value?.id !== id || !optionalFlag(value.hidden)) return false
  if (kind === 'course') return course(value)
  if (kind === 'test') return practiceTest(value)
  if (kind === 'question') return question(value)
  return false
}
