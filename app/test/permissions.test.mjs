import test from 'node:test'
import assert from 'node:assert/strict'
import { accessPolicy } from '../src/auth.js'
import { capabilities, roleLabels, rolePresets } from '../web/roles.js'
import { canStudy, expiredAttempts, store } from '../web/data.js'
import { students } from '../web/students.js'

const personal = { user:{id:'owner'} }
const local = { local:true, user:{id:'local'} }
const invited = access => ({user:{id:'member', role:'student', access, courseIds:['one']}})

test('role defaults agree across the Worker and the role picker', () => {
  assert.deepEqual(Object.keys(roleLabels), Object.keys(rolePresets))
  for (const [role, defaults] of Object.entries(rolePresets)) {
    const saved = accessPolicy({role})
    if (role === 'user') assert.equal(saved,null)
    else assert.deepEqual(saved, {role, permissions:defaults})
    const actor = capabilities(invited(saved))
    assert.equal(actor.label, roleLabels[role])
    assert.equal(actor.invited,true)
    assert.equal(actor.owner,false)
    assert.equal(actor.backup,false)
    assert.equal(actor.directory,defaults.manageUsers || defaults.viewResults)
    for (const [key, value] of Object.entries(defaults)) assert.equal(actor[key],value)
  }
  for (const role of ['owner','__proto__','constructor','toString',['user'],null]) {
    assert.equal(accessPolicy({role}),undefined)
  }
  for (const permissions of [{name:'Owner'},{manageUsers:1},{editCourses:'true'}]) {
    assert.equal(accessPolicy({role:'user',permissions}),undefined)
  }
})

test('capabilities follow individual permissions independently of role labels', () => {
  for (const role of Object.keys(rolePresets)) {
    for (let mask=0; mask<8; mask++) {
      const permissions = {manageUsers:!!(mask&1),editCourses:!!(mask&2),viewResults:!!(mask&4)}
      const actor = capabilities(invited(accessPolicy({role,permissions})))
      for (const [key, value] of Object.entries(permissions)) assert.equal(actor[key],value)
      assert.equal(actor.directory,permissions.manageUsers || permissions.viewResults)
      assert.equal(actor.backup,false)
      assert.equal(actor.owner,false)
    }
  }
  for (const access of [{role:'admin'}, {role:'admin',permissions:{editCourses:'true'}},
    {role:'unknown', permissions:rolePresets.admin}]) {
    const actor = capabilities(invited(access))
    assert.equal(actor.editCourses,false)
    assert.equal(actor.directory,false)
  }
})

test('only an identified owner has both online account management and backup tools', () => {
  const owner = capabilities(personal)
  assert.ok(owner.owner && owner.editCourses && owner.manageUsers && owner.viewResults && owner.backup)
  const offline = capabilities(local)
  assert.ok(offline.local && offline.editCourses && offline.backup)
  assert.ok(!offline.owner && !offline.directory && !offline.manageUsers && !offline.viewResults)
  for (const session of [null,{}, {user:null}, {user:{}}, {local:true}, {user:{id:'a',role:'admin'}}]) {
    const access = capabilities(session)
    assert.ok(!access.owner && !access.directory && !access.editCourses && !access.backup)
  }
})

test('a visible course needs a current profile and revoked courses stay unavailable to regular users', t => {
  const {session,catalog} = store
  t.after(() => Object.assign(store,{session,catalog}))
  store.catalog = {courses:[{id:'one'}]}
  store.session = invited()
  assert.equal(canStudy('one'),true)
  assert.equal(canStudy('two'),false)
  store.session = invited(accessPolicy({role:'editor'}))
  assert.equal(canStudy('two'),true)
  store.session = null
  assert.equal(canStudy('one'),false)
})

test('no roster request or stale controls without directory access', async t => {
  const previous = store.session
  t.after(() => { store.session = previous })
  t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected roster request'))
  for (const session of [null,local,invited(),invited(accessPolicy({role:'editor'}))]) {
    store.session = session
    const root = {innerHTML:'Previous users', onclick(){}}
    await students(root,{})
    assert.equal(root.innerHTML,'')
    assert.equal(root.onclick,null)
  }
})

test('background polling skips closed, paused, extra-time, active and unassigned attempts', t => {
  const { session, catalog, rows } = store
  t.after(() => Object.assign(store, {session, catalog, rows}))
  store.session = invited()
  store.catalog = {courses:[{id:'one'}]}
  store.rows = new Map()
  function seed(id, extra={}) {
    store.rows.set('attempt/'+id, {kind:'attempt', value:{
      id,courseId:'one',createdAt:1,deadline:1000,score:null,...extra
    }})
  }
  for(let i=0;i<1000;i++)seed(String(i), {score:{correct:1,total:1}})
  seed('later', {deadline:5000})
  seed('active')
  seed('paused', {timing:{pausedAt:100}})
  seed('extended', {timing:{overtime:true}})
  seed('revoked', {courseId:'two'})
  seed('due', {timing:{pausedMs:500}})
  store.rows.set('attempt/deleted', {kind:'attempt',value:null})
  assert.equal(expiredAttempts('active',1499).next().done, true)
  assert.deepEqual([...expiredAttempts('active',1500)].map(a=>a.id), ['due'])
  store.session = personal
  assert.deepEqual([...expiredAttempts('active',1500)].map(a=>a.id), ['revoked','due'])
})
