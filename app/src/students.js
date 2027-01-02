import { payload } from './pages.js'
import { studentSession, session, accessPolicy } from './auth.js'
import { proofShape, usernameShape, verifierKey } from './admin.js'
import { availableCourses } from './sharing.js'

const utf8 = new TextEncoder()
const base64 = buffer => btoa(String.fromCharCode(...new Uint8Array(buffer)))
const encode = buffer => base64(buffer).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '')
const inviteDigest = async token => encode(await crypto.subtle.digest('SHA-256', utf8.encode(token)))
const material = (student, salt, proof) => utf8.encode(JSON.stringify([student.owner_id, student.id, student.username, salt, proof]))
const fail = (status, error) => Response.json({ error }, { status })
const invalidInvite = () => fail(410, 'This link has expired or has already been used. Ask your administrator for a new invitation.')
const denied = () => fail(401, 'Check your username and password and try again.')
const ok = () => Response.json({ ok: true })
const invalid = () => fail(400, 'Check your details and try again.')

// Only explicit student identities can sign in here. GitHub and admin credentials
// are verified independently and cannot be issued by redeeming an invitation.
export async function studentAuth(request, env, url) {
  if (request.method !== 'POST') return fail(405, 'Use POST.')
  const path = url.pathname
  const owner = String(env.GITHUB_OWNER_ID)
  const data = await payload(request)
  if (path === '/api/student/inspect' || path === '/api/student/accept') {
    if (!proofShape(data?.token)) return invalidInvite()
    const digest = await inviteDigest(data.token)
    const row = await env.DB.prepare(`SELECT owner_id,id,username,invite_until FROM students
      WHERE owner_id=? AND invite_hash=? AND invite_until>? AND active=1 AND verifier IS NULL`)
      .bind(owner, digest, Date.now()).first()
    if (!row) return invalidInvite()
    if (path.endsWith('/inspect')) return Response.json({ username: row.username, expiresAt: row.invite_until })
    if (!proofShape(data.salt) || !proofShape(data.proof)) return invalid()
    if (await session(request, env, null)) return fail(409, 'Sign out of the current account before using this invitation.')
    const verifier = base64(await crypto.subtle.sign('HMAC', await verifierKey(env, 'student'), material(row, data.salt, data.proof)))
    const revision = crypto.randomUUID()
    const now = Date.now()
    // Atomic redemption prevents two browsers using the same link.
    const saved = await env.DB.prepare(`UPDATE students SET invite_hash=NULL,invite_until=NULL,
      verifier=?,salt=?,revision=?,attempts=0,window_until=0,last_login=?
      WHERE id=? AND owner_id=? AND active=1 AND invite_hash=? AND invite_until>? AND verifier IS NULL`)
      .bind(verifier, data.salt, revision, now, row.id, owner, digest, now).run()
    return saved.meta.changes ? studentSession(env, url.origin, row.id, revision) : invalidInvite()
  }
  const name = usernameShape(data?.username) ? data.username.toLowerCase() : ''
  if (path === '/api/student/salt') {
    // Unknown names get a stable, indistinguishable salt and the same response shape.
    const row = await env.DB.prepare('SELECT salt FROM students WHERE owner_id=? AND username=? AND active=1')
      .bind(owner, name).first()
    const dummy = await crypto.subtle.sign('HMAC', await verifierKey(env, 'student'), utf8.encode('salt:' + owner + ':' + name))
    return Response.json({ salt: row?.salt || encode(dummy) })
  }
  if (path !== '/api/student/login') return fail(404, 'Not found.')
  if (!name || !proofShape(data.proof)) return denied()
  if (await session(request, env, null)) return fail(409, 'Sign out of your current account first.')
  const now = Date.now()
  const row = await env.DB.prepare(`UPDATE students SET
    attempts=CASE WHEN window_until<=? THEN 1 ELSE attempts+1 END,
    window_until=CASE WHEN window_until<=? THEN ? ELSE window_until END
    WHERE username=? AND owner_id=? AND active=1 AND verifier IS NOT NULL AND (attempts<5 OR window_until<=?)
    RETURNING id,username,owner_id,salt,verifier,revision`)
    .bind(now, now, now + 300000, name, owner, now).first()
  if (!row) {
    const limited = await env.DB.prepare(`SELECT window_until FROM students WHERE owner_id=? AND username=?
      AND active=1 AND attempts>=5 AND window_until>?`).bind(owner, name, now).first()
    if (!limited) return denied()
    return Response.json({ error:'Too many attempts. Try again in five minutes.' }, {
      status:429, headers:{'Retry-After':String(Math.ceil((limited.window_until - now) / 1000))}
    })
  }
  const valid = await crypto.subtle.verify('HMAC', await verifierKey(env, 'student'),
    Uint8Array.from(atob(row.verifier), c => c.charCodeAt(0)), material(row, row.salt, data.proof))
  if (!valid) return denied()
  const result = await env.DB.prepare(`UPDATE students SET attempts=0,window_until=0,last_login=?
    WHERE id=? AND owner_id=? AND active=1 AND revision=? AND verifier IS NOT NULL`)
    .bind(now, row.id, owner, row.revision).run()
  if (!result.meta.changes) return denied()
  return studentSession(env, url.origin, row.id, row.revision)
}

// Delegates can only administer ordinary accounts. Without full library
// access they cannot issue credentials for accounts with wider assignments.
function directoryScope(actor, owner) {
  const isOwner = actor.id === owner && !actor.role
  const permissions = actor.role === 'student' ? actor.access?.permissions : null
  const manage = isOwner || permissions?.manageUsers === true
  const scores = isOwner || permissions?.viewResults === true
  const allowed = !isOwner && manage && !permissions.editCourses ? new Set(actor.courseIds) : null
  let filter = 'owner_id=?'
  const params = [owner]
  if (!isOwner) {
    filter += ' AND access_policy IS NULL AND id<>?'
    params.push(actor.id)
    if (allowed) {
      filter += ' AND NOT EXISTS (SELECT 1 FROM json_each(course_ids) c WHERE c.value NOT IN (SELECT value FROM json_each(?)))'
      params.push(JSON.stringify([...allowed]))
    }
  }
  // Recheck the manager in the write itself, including after concurrent
  // demotions, suspensions and changes to the manager's assignments.
  const guard = isOwner ? '' : ` AND EXISTS (SELECT 1 FROM students AS manager
    WHERE manager.id=? AND manager.owner_id=? AND manager.revision=? AND manager.active=1
      AND manager.verifier IS NOT NULL AND json_extract(manager.access_policy,'$.permissions.manageUsers')=1)`
  const actorParams = isOwner ? [] : [actor.id, owner, actor.revision]
  return { isOwner, manage, scores, allowed, filter, params, guard, actorParams }
}

// Only aggregate performance and the ten most recent scores leave the database.
// Personal answers, preferences, bookmarks, hashes and invite codes stay out.
async function overview(env, origin, scope) {
  const { isOwner, manage, scores, allowed, filter, params } = scope
  const courses = manage ? (await availableCourses(env, origin)).filter(c => !allowed || allowed.has(c.id)) : []
  const { results } = await env.DB.prepare(`SELECT id,username,active,course_ids,invite_until,last_login,
    verifier IS NOT NULL AS enrolled,access_policy,delegated_credential FROM students WHERE ${filter} ORDER BY username`)
    .bind(...params).all()
  const list = new Map(results.map(row => [row.id, {
    id: row.id, username: row.username, active: !!row.active, enrolled: !!row.enrolled,
    ...(manage && { inviteExpiresAt:row.invite_until, courseIds:JSON.parse(row.course_ids) }),
    ...(isOwner && row.access_policy && { access:accessPolicy(JSON.parse(row.access_policy)) }),
    ...(isOwner && row.delegated_credential && { delegatedCredential:true }),
    ...(scores && { completed:0, accuracy:null, lastActive:row.last_login, results:[] })
  }]))
  if (scores && list.size) {
    const grades = await env.DB.prepare(`WITH scored AS (
      SELECT a.user_id,a.updated_at,
        substr(json_extract(a.payload,'$.title'),1,320) AS title,
        json_extract(a.payload,'$.mode') AS mode,
        json_extract(a.payload,'$.score.correct') AS correct,
        json_extract(a.payload,'$.score.total') AS total,
        json_extract(a.payload,'$.finishedAt') AS finishedAt
      FROM app_records a WHERE a.kind='attempt' AND a.user_id IN (SELECT id FROM students WHERE ${filter})
        AND a.payload IS NOT NULL AND json_type(a.payload,'$.score')='object'
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY user_id ORDER BY finishedAt DESC, updated_at DESC) AS rn,
        count(*) OVER (PARTITION BY user_id) AS completed,
        round(100.0*sum(correct) OVER (PARTITION BY user_id)/nullif(sum(total) OVER (PARTITION BY user_id),0)) AS accuracy,
        max(updated_at) OVER (PARTITION BY user_id) AS recent
      FROM scored
    ) SELECT * FROM ranked WHERE rn <= 10 ORDER BY rn`).bind(...params).all()
    for (const {user_id,completed,accuracy,recent,title,mode,correct,total,finishedAt} of grades.results) {
      const student = list.get(user_id)
      if (!student) continue
      student.completed = completed
      student.accuracy = accuracy
      student.lastActive = Math.max(student.lastActive || 0, recent)
      student.results.push({title, mode, correct, total, finishedAt})
    }
  }
  return Response.json({ courses, students: [...list.values()] })
}

const forbidden = () => fail(403, 'Your account cannot make this change.')
const retry = () => fail(409, 'Access changed. Refresh the user list and try again.')

export async function classroom(request, env, url, actor) {
  const owner = String(env.GITHUB_OWNER_ID)
  if (!actor?.id) return forbidden()
  const scope = directoryScope(actor, owner)
  const { isOwner, manage, scores, allowed, filter, params, guard, actorParams } = scope
  if (!isOwner && !actor.revision) return forbidden()
  if (request.method === 'GET') return manage || scores ? overview(env, url.origin, scope) : forbidden()
  if (!manage) return forbidden()
  if (request.method !== 'POST') return fail(405, 'Use GET or POST.')
  const body = await payload(request, 32768)
  const { action, id, active, courseIds, username } = body || {}
  if (!['create','invite','access','status'].includes(action)) return invalid()
  if (action !== 'create' && (typeof id !== 'string' || !/^student-[a-f0-9-]{36}$/.test(id))) return invalid()
  if (Object.hasOwn(body,'role') || Object.hasOwn(body,'permissions')) return invalid()
  const setPolicy = Object.hasOwn(body,'access')
  let policy = null
  if (setPolicy) {
    if (!isOwner) return forbidden()
    if (action !== 'create' && action !== 'access') return invalid()
    const parsed = accessPolicy(body.access)
    if (parsed === undefined) return invalid()
    if (parsed) policy = JSON.stringify(parsed)
  }
  const target = 'id=? AND '+filter+guard
  const targetParams = [id,...params,...actorParams]
  if (action === 'status') {
    if (typeof active !== 'boolean') return invalid()
    // Suspension invalidates every session and cancels unredeemed links.
    const result = await env.DB.prepare(`UPDATE students SET active=?, revision=?,
      invite_hash=CASE WHEN ?=0 THEN NULL ELSE invite_hash END,
      invite_until=CASE WHEN ?=0 THEN NULL ELSE invite_until END
      WHERE ${target}`)
      .bind(+active, crypto.randomUUID(), +active, +active, ...targetParams).run()
    return result.meta.changes ? ok() : isOwner ? fail(404, 'User not found.') : forbidden()
  }
  let current, assigned
  if (action === 'access') {
    current = await env.DB.prepare(`SELECT active,course_ids,access_policy,revision,delegated_credential,
      verifier IS NOT NULL AS enrolled FROM students WHERE ${target}`).bind(...targetParams).first()
    if (!current) return isOwner ? fail(404, 'User not found.') : forbidden()
    if (!setPolicy) policy = current.access_policy
  }
  if (action === 'create' || action === 'access') {
    if (courseIds === undefined && current && setPolicy) assigned = current.course_ids
    else {
      if (!Array.isArray(courseIds) || new Set(courseIds).size !== courseIds.length) return invalid()
      if (allowed && courseIds.some(cid => !allowed.has(cid))) return forbidden()
      const visible = new Set((await availableCourses(env, url.origin)).map(c => c.id))
      if (current) for (const existing of JSON.parse(current.course_ids)) visible.add(existing)
      if (courseIds.some(cid => typeof cid !== 'string' || !visible.has(cid))) {
        return fail(400, 'One of these courses is unavailable. Refresh the list and try again.')
      }
      assigned = JSON.stringify(courseIds)
    }
    if (current) {
      // Never carry a pending invitation or a manager-issued credential
      // into an elevated account. Only the owner sees its replacement link.
      const replace = policy && policy !== current.access_policy && (!current.enrolled || current.delegated_credential)
      if (!replace) {
        const result = await env.DB.prepare(`UPDATE students SET course_ids=?, access_policy=?, revision=?
          WHERE ${target} AND revision=?`)
          .bind(assigned, policy, crypto.randomUUID(), ...targetParams, current.revision).run()
        return result.meta.changes ? ok() : retry()
      }
      if (!current.active) return fail(409, 'Restore access before granting this user a new role.')
    } else if (!usernameShape(username) || username.toLowerCase() === 'admin') {
      return fail(400, 'Choose a username of 3–40 letters, numbers, periods, hyphens or underscores. Admin is reserved.')
    }
  }
  const token = encode(crypto.getRandomValues(new Uint8Array(32)))
  const digest = await inviteDigest(token)
  const now = Date.now()
  const until = now + 48 * 60 * 60 * 1000
  if (action === 'create') {
    const result = await env.DB.prepare(`INSERT INTO students
      (id,owner_id,username,course_ids,invite_hash,invite_until,revision,created_at,access_policy,delegated_credential)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS
        (SELECT 1 FROM admin_login WHERE user_id=? AND username=? COLLATE NOCASE)${guard}
      ON CONFLICT(owner_id,username) DO NOTHING`)
      .bind('student-' + crypto.randomUUID(), owner, username, assigned, digest, until,
        crypto.randomUUID(), now, policy, +!isOwner, owner, username, ...actorParams).run()
    if (!result.meta.changes) return fail(409, 'Username unavailable or your access changed. Refresh and try again.')
  } else {
    const promoting = action === 'access'
    const result = await env.DB.prepare(`UPDATE students SET invite_hash=?,invite_until=?,revision=?,
      verifier=NULL,salt=NULL,attempts=0,window_until=0,delegated_credential=?
      ${promoting ? ',course_ids=?,access_policy=?' : ''}
      WHERE ${target} AND active=1 ${promoting ? 'AND revision=?' : ''}`)
      .bind(digest, until, crypto.randomUUID(), +!isOwner, ...(promoting ? [assigned,policy] : []),
        ...targetParams, ...(promoting ? [current.revision] : [])).run()
    if (!result.meta.changes) return promoting ? retry() : isOwner ?
      fail(409, 'Restore this user before creating a new link.') : forbidden()
  }
  return Response.json({ inviteUrl: url.origin + '/#invite=' + token, expiresAt: until })
}
