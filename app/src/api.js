// Used by both the Worker and the local server, after authentication.
import { verifyAttempt } from './grading.js'
import { validContent } from './content.js'
import { validTarget } from './targets.js'
import { validTiming } from '../web/engine.js'
const KINDS = new Set(['attempt', 'settings', 'bookmark', 'course', 'test',
  'question', 'revision', 'image', 'archive', 'profile'])
const VERSIONED = new Set(['question', 'test', 'course'])
const IMAGE_BYTES = 900 * 1024
const VALUE_BYTES = 1024 * 1024
const COLUMNS = 'kind, id, payload, version, updated_at'
const HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin'
}

class InputError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function json(body, status = 200, extra = {}) {
  return Response.json(body, { status, headers: { ...HEADERS, ...extra } })
}

function methodError(allow) {
  return json({ error: 'Method not allowed.' }, 405, { Allow: allow })
}

function mime(request) {
  return (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase()
}

// Apply limits to the actual stream too, including requests with no Content-Length.
async function boundedBody(request, limit) {
  const tooLarge = () => new InputError(413, 'Upload exceeds the size limit.')
  if (Number(request.headers.get('Content-Length')) > limit) throw tooLarge()
  if (!request.body) throw new InputError(400, 'A request body is required.')
  const reader = request.body.getReader()
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        reader.cancel().catch(() => {})
        throw tooLarge()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function record(row) {
  if (!row) return null
  const { kind, id, payload, version, updated_at } = row
  return { kind, id, value: payload === null ? null : JSON.parse(payload), version, updatedAt: updated_at }
}

const stateTag = tag => 'W/"state-' + (tag || 'empty') + '"'

async function state(request, db, owner, shared = null) {
  // A delegated editor sees two namespaces. Never include the owner's
  // private profile, settings or study records in the editor's response.
  const tags = shared === null ? 'SELECT tag FROM app_state_tags WHERE user_id = ?' :
    "SELECT COALESCE((SELECT tag FROM app_state_tags WHERE user_id=?),'') || '.' || " +
    "COALESCE((SELECT tag FROM app_state_tags WHERE user_id=?),'') AS tag"
  const args = shared === null ? [owner] : [owner, shared]
  const conditional = request.headers.get('If-None-Match')
  if (conditional) {
    const current = await db.prepare(tags).bind(...args).first()
    const etag = stateTag(current?.tag)
    if (conditional.trim() === '*' || conditional.split(',').some(tag =>
      tag.trim().replace(/^W\//, '') === etag.slice(2))) {
      return new Response(null, { status: 304, headers: { ...HEADERS, ETag: etag } })
    }
  }
  // The body and tag must refer to the same snapshot, even after a concurrent write.
  const rows = shared === null ? 'r.user_id=?' :
    "(r.user_id=? AND r.kind IN ('attempt','bookmark','settings','profile')) OR " +
    "(r.user_id=? AND r.kind IN ('course','test','question'))"
  const { results } = await db.prepare(
    'SELECT t.tag, r.kind, r.id, r.payload, r.version, r.updated_at FROM (' + tags + ') t ' +
    'LEFT JOIN app_records r ON ' + rows + ' ORDER BY r.kind, r.id'
  ).bind(...args, ...args).all()
  const records = results[0]?.id == null ? [] : results.map(record)
  return json({ records }, 200, { ETag: stateTag(results[0]?.tag) })
}

// Student accounts can save only their personal study data. In particular,
// a fabricated kind never produces edits, uploads or revisions.
function validateStudent(student, kind, id, value) {
  const canStudy = id => student.access?.permissions?.editCourses === true || student.courseIds.includes(id)
  const bad = () => { throw new InputError(400, 'Invalid study record.') }
  const string = (s, limit) => typeof s === 'string' && s.length <= limit
  const plain = x => x && typeof x === 'object' && !Array.isArray(x)
  const integer = (x, max) => Number.isSafeInteger(x) && x >= 0 && x <= max
  if (kind === 'bookmark') {
    if (value !== null && (!string(value?.attemptId, 200) || !string(value.title, 300) ||
        !string(value.examCode || '', 64) || !string(value.domain || '', 1000))) bad()
    return
  }
  if (kind === 'settings' && id === 'preferences') {
    if (!['light','dark'].includes(value?.theme) || !integer(value.size, 500) || !value.size ||
        (value.favorite && !canStudy(value.favorite))) bad()
    return
  }
  if (kind !== 'attempt' || !value || value.id !== id || !canStudy(value.courseId)) {
    throw new InputError(403, 'This action requires access to the course.')
  }
  const n = value.ids?.length
  if (!['mock','practice'].includes(value.mode) || !string(value.title, 512) ||
      !string(value.examCode, 64) || !Array.isArray(value.ids) || !n || n > 5000 ||
      !value.ids.every(q => string(q,200)) || !integer(value.position, n - 1) ||
      !Array.isArray(value.checked) || !Array.isArray(value.flagged) ||
      !plain(value.answers) || !plain(value.revisions) || !Object.values(value.answers).every(
        picks => Array.isArray(picks) && picks.every(p => typeof p === 'string' && /^[A-Z]$/.test(p))) ||
      !integer(value.createdAt, 8640000000000000) || !integer(value.updatedAt, 8640000000000000)) bad()
  if (value.score !== null) {
    const {correct, wrong, skipped, total, byTopic, outcomes} = value.score || {}
    if (!integer(value.finishedAt, 8640000000000000) || total !== n || !plain(byTopic) || !plain(outcomes) ||
        ![correct,wrong,skipped].every(x=>integer(x,n)) || correct+wrong+skipped !== n) bad()
  } else if (value.finishedAt !== null) bad()
}

// Bind permission to the authenticated credential revision in the write
// itself. A concurrent suspension or demotion cancels a pending shared edit.
function writeAccess(editor, shared) {
  return editor ? {
    sql: ' AND EXISTS (SELECT 1 FROM students WHERE id=? AND owner_id=? AND active=1 AND verifier IS NOT NULL AND revision=?)',
    args: [editor.id, shared, editor.revision]
  } : { sql: '', args: [] }
}

async function putRecord(request, env, owner, kind, id, student, editor = null) {
  const db = env.DB
  if (mime(request) !== 'application/json') throw new InputError(415, 'Expected application/json.')
  // Allow room for the envelope in addition to the value.
  const bytes = await boundedBody(request, VALUE_BYTES + 4096)
  let input
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new InputError(400, 'Expected valid UTF-8 JSON.')
  }
  const { value, version } = input ?? {}
  if (!Number.isSafeInteger(version) || version < 0 || version === Number.MAX_SAFE_INTEGER ||
      typeof value !== 'object' || Array.isArray(value)) {
    throw new InputError(400, 'Supply a nonnegative version and an object or null value.')
  }
  if (editor && (!validContent(kind, id, value) ||
      !await validTarget(env, new URL(request.url).origin, kind, id, value))) {
    throw new InputError(400, 'Check the course, test, question and linked images before saving.')
  }
  if (student) validateStudent(student, kind, id, value)
  if (kind === 'attempt' && value !== null && !validTiming(value)) {
    throw new InputError(400, 'Invalid mock exam timing.')
  }
  if (student && kind === 'attempt') {
    const existing = version === 0 ? null : await db.prepare(
      'SELECT ' + COLUMNS + ' FROM app_records WHERE user_id=? AND kind=? AND id=?'
    ).bind(owner, kind, id).first()
    if (version && existing?.version !== version) {
      return json({ error: 'This record changed. Reload the latest version before saving.', record: record(existing) }, 409)
    }
    if (!(await verifyAttempt(env, new URL(request.url).origin, student, value, record(existing)?.value))) {
      throw new InputError(400, 'This attempt does not match the assigned questions or answers. Reload and try again.')
    }
  }
  const payload = value === null ? null : JSON.stringify(value)
  if (payload !== null && new TextEncoder().encode(payload).byteLength > VALUE_BYTES) {
    throw new InputError(413, 'Record values must fit within 1 MiB.')
  }

  // The version check and write must be a single statement. A null value leaves
  // its row in place so a stale offline create cannot resurrect a deletion.
  const guard = writeAccess(editor, String(env.GITHUB_OWNER_ID))
  const row = version === 0
    ? await db.prepare('INSERT INTO app_records (user_id, kind, id, payload, version, updated_at) ' +
        'SELECT ?, ?, ?, ?, 1, ? WHERE 1' + guard.sql + ' ON CONFLICT(user_id, kind, id) DO NOTHING RETURNING ' + COLUMNS)
      .bind(owner, kind, id, payload, Date.now(), ...guard.args).first()
    : await db.prepare('UPDATE app_records SET payload = ?, version = version + 1, ' +
        'updated_at = max(updated_at + 1, ?) WHERE user_id = ? AND kind = ? AND id = ? AND version = ? ' +
        guard.sql + ' RETURNING ' + COLUMNS)
      .bind(payload, Date.now(), owner, kind, id, version, ...guard.args).first()
  if (row) return json({ record: record(row) })
  if (editor && !await db.prepare('SELECT 1 WHERE 1' + guard.sql).bind(...guard.args).first()) {
    throw new InputError(403, 'Access changed. Sign in again to continue.')
  }
  const latest = await db.prepare('SELECT ' + COLUMNS + ' FROM app_records WHERE user_id = ? AND kind = ? AND id = ?')
    .bind(owner, kind, id).first()
  return json({ error: 'This record changed. Reload the latest version before saving.', record: record(latest) }, 409)
}

function imageHeader(bytes, type) {
  const n = bytes.length
  const data = new DataView(bytes.buffer, bytes.byteOffset, n)
  const ascii = (i, s) => [...s].every((c, j) => bytes[i + j] === c.charCodeAt(0))
  if (type === 'image/png') {
    return n >= 57 && ascii(0, '\x89PNG\r\n\x1a\n') && data.getUint32(8) === 13 &&
      ascii(12, 'IHDR') && data.getUint32(16) > 0 && data.getUint32(20) > 0 &&
      ascii(n - 12, '\0\0\0\0IEND\xaeB\x60\x82')
  }
  if (type === 'image/jpeg') {
    return n >= 16 && ascii(0, '\xff\xd8\xff') && ascii(n - 2, '\xff\xd9')
  }
  if (type === 'image/gif') {
    return n >= 26 && (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) &&
      data.getUint16(6, true) > 0 && data.getUint16(8, true) > 0 && bytes[n - 1] === 0x3b
  }
  return type === 'image/webp' && n >= 26 && ascii(0, 'RIFF') &&
    data.getUint32(4, true) === n - 8 && ascii(8, 'WEBP') &&
    (ascii(12, 'VP8 ') || ascii(12, 'VP8L') || ascii(12, 'VP8X')) &&
    data.getUint32(16, true) <= n - 20
}

async function image(request, db, owner, id, editor) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new InputError(400, 'Expected an image UUID.')
  }
  id = id.toLowerCase()
  if (request.method === 'GET') {
    const row = await db.prepare('SELECT mime, data FROM app_images WHERE user_id = ? AND id = ?')
      .bind(owner, id).first()
    if (!row) throw new InputError(404, 'Image not found.')
    // Cloudflare returns BLOBs as number arrays. Node uses Uint8Array.
    const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data)
    return new Response(bytes, { headers: {
      ...HEADERS, 'Content-Type': row.mime, 'Content-Length': String(bytes.byteLength),
      'Content-Security-Policy': "default-src 'none'; sandbox"
    } })
  }
  if (request.method !== 'PUT') return methodError('GET, PUT')
  const contentType = mime(request).replace(/^image\/jpg$/, 'image/jpeg')
  if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(contentType)) {
    throw new InputError(415, 'Expected a PNG, JPEG, GIF or WebP file.')
  }
  const bytes = await boundedBody(request, IMAGE_BYTES)
  if (!imageHeader(bytes, contentType)) throw new InputError(415, 'Image header does not match its format.')
  const guard = writeAccess(editor, owner)
  const saved = await db.prepare('INSERT INTO app_images (user_id, id, mime, data, created_at) ' +
    'SELECT ?, ?, ?, ?, ? WHERE 1' + guard.sql + ' ON CONFLICT(user_id, id) DO NOTHING RETURNING id')
    .bind(owner, id, contentType, bytes.buffer, Date.now(), ...guard.args).first()
  if (!saved) throw new InputError(409, 'That image already exists. Use a new ID.')
  return json({ id, url: '/api/images/' + id, contentType, size: bytes.length }, 201)
}

export async function api(request, env, userId, student = null) {
  try {
    if (!(typeof userId === 'string' && userId.trim()) && !Number.isSafeInteger(userId)) {
      throw new InputError(401, 'Sign in to continue.')
    }
    const owner = String(userId)
    const editor = student?.access?.permissions?.editCourses === true ? student : null
    const shared = editor ? String(env.GITHUB_OWNER_ID) : null
    const url = new URL(request.url)
    const origin = request.headers.get('Origin')
    if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      throw new InputError(403, 'Cross-site requests are not allowed.')
    }
    const db = env.DB
    if (url.pathname === '/api/state') {
      if (request.method !== 'GET') return methodError('GET')
      return await state(request, db, owner, shared)
    }
    const file = /^\/api\/images\/([^/]+)$/.exec(url.pathname)
    if (file) return await image(request, db, shared ?? owner, file[1], editor)
    const match = /^\/api\/(state|versions)\/([^/]+)\/([^/]+)$/.exec(url.pathname)
    if (!match) throw new InputError(404, 'Route not found.')
    const [, action, kind, rawId] = match
    let id
    try { id = decodeURIComponent(rawId) } catch { throw new InputError(400, 'Invalid record ID.') }
    if (!KINDS.has(kind) || !/^[a-z0-9_.:-]{1,200}$/i.test(id) || id === '.' || id === '..') {
      throw new InputError(400, 'Invalid record kind or ID.')
    }
    if (action === 'state') {
      if (request.method !== 'PUT') return methodError('PUT')
      if (editor && (VERSIONED.has(kind) || (kind === 'profile' && id === 'course-order'))) {
        return await putRecord(request, env, kind === 'profile' ? owner : shared, kind, id, null, editor)
      }
      return await putRecord(request, env, owner, kind, id, student)
    }
    if (!VERSIONED.has(kind)) throw new InputError(400, 'No version history for this record kind.')
    if (request.method !== 'GET') return methodError('GET')
    const { results } = await db.prepare('SELECT ' + COLUMNS +
      ' FROM app_versions WHERE user_id = ? AND kind = ? AND id = ? ORDER BY version DESC')
      .bind(shared ?? owner, kind, id).all()
    return json({ records: results.map(record) })
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, error.status)
    // Do not echo SQL, user data, or details of the underlying storage provider.
    return json({ error: 'Storage is unavailable. Please retry.' }, 500)
  }
}
