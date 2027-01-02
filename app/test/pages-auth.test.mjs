import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import worker from '../src/worker.js'
import { openDatabase } from '../scripts/d1-local.mjs'

const host = 'https://quiz.example'
const origin = 'https://owner.github.io'
const site = origin + '/prepdeck/'
const other = 'https://other.example'
const bytes = () => randomBytes(32).toString('base64url')
const challenge = raw => createHash('sha256').update(raw).digest('base64url')
const run = (env, path, init) => worker.fetch(new Request(host + path, init), env, {})
const page = (env, path, token, init = {}) => run(env, path, {
  ...init, headers: {
    Origin: origin, 'Sec-Fetch-Site': 'cross-site',
    ...(token && { Authorization: 'Bearer ' + token }), ...init.headers
  }
})
const headers = { 'Content-Type': 'application/json' }
const exchange = (env, {ticket, verifier}, extra = {}) => page(env, '/auth/exchange', null, {
  method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify({ticket, verifier})
})

function setup(t, id = 3001) {
  const DB = openDatabase(':memory:')
  t.after(() => DB.close())
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://github.com/login/oauth/access_token') {
      return Response.json({access_token: 'stub-github-token'})
    }
    if (url === 'https://api.github.com/user' && init.headers.Authorization === 'Bearer stub-github-token') {
      return Response.json({ id, login: 'example-owner' })
    }
    throw new Error('Unexpected network request')
  })
  return {
    DB, APP_ORIGIN: host, PAGES_URL: site, GITHUB_CLIENT_ID: 'mock-client',
    GITHUB_CLIENT_SECRET: bytes(), SESSION_SECRET: bytes(), GITHUB_OWNER_ID: '3001',
    ASSETS: { async fetch(req) {
      assert.equal(req.headers.has('Authorization'), false)
      assert.equal(req.headers.has('Cookie'), false)
      return new Response(new URL(req.url).pathname, {headers:{'Access-Control-Allow-Origin':'*'}})
    }}
  }
}

async function start(env, pages = true) {
  const verifier = bytes()
  const path = '/auth/login' + (pages ? '?pages=1&challenge=' + challenge(verifier) + '&next=' + other : '')
  const res = await run(env, path, pages ? { headers: {
    'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'document'
  } } : undefined)
  assert.equal(res.status, 303)
  assert.equal(res.headers.has('Access-Control-Allow-Origin'), false)
  const target = new URL(res.headers.get('Location'))
  assert.equal(target.origin, 'https://github.com')
  assert.equal(target.searchParams.get('redirect_uri'), host + '/auth/callback')
  assert.notEqual(target.searchParams.get('code_challenge'), challenge(verifier))
  const cookie = res.headers.getSetCookie()[0].split(';')[0]
  const pathBack = '/auth/callback?code=mock-code&state=' + target.searchParams.get('state')
  const finish = (e = env, path = pathBack) => run(e, path, { headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' } })
  return { verifier, finish }
}

async function ticketFor(env) {
  const {verifier,finish} = await start(env)
  const res = await finish()
  assert.equal(res.status, 303)
  assert.equal(res.headers.getSetCookie().length, 1)
  assert.match(res.headers.get('Set-Cookie'), /^__Host-quiz_oauth=;.*Max-Age=0/)
  const target = new URL(res.headers.get('Location'))
  assert.equal(target.origin + target.pathname, site)
  assert.equal(target.search, '')
  assert.match(target.hash, /^#ticket=[\w-]{43}$/)
  return {ticket:target.hash.slice('#ticket='.length),verifier}
}

async function bearer(env) {
  const res = await exchange(env, await ticketFor(env))
  assert.equal(res.status, 200)
  assert.equal(res.headers.has('Set-Cookie'), false)
  const {token}=await res.json()
  assert.match(token,/^[\w-]+\.[\w-]{43}$/)
  assert.doesNotMatch(Buffer.from(token.split('.')[0],'base64url').toString(), /stub-github-token/)
  return token
}

function cors(res, status) {
  assert.equal(res.status, status)
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), origin)
  assert.equal(res.headers.has('Access-Control-Allow-Credentials'), false)
  assert.match(res.headers.get('Vary'), /Origin/)
  assert.match(res.headers.get('Cache-Control'), /no-store/)
}

test('Pages is disabled by default, rejects other origins, and preflights only approved headers', async t => {
  const env = setup(t)
  for (const PAGES_URL of [undefined, host, 'http://owner.github.io/', 'https://*.github.io/', site+'?redirect', site+'#x']) {
    const e={...env,PAGES_URL}
    const response=await page(e,'/api/session')
    assert.equal(response.status,403)
    assert.equal(response.headers.has('Access-Control-Allow-Origin'),false)
    assert.equal((await run(e,'/auth/login?pages=1&challenge='+bytes())).status,400)
  }
  const pre = {method:'OPTIONS',headers:{'Access-Control-Request-Method':'PUT','Access-Control-Request-Headers':'authorization, content-type, if-none-match'}}
  for (const path of ['/api/state','/auth/exchange','/bank/catalog.json']) {
    const res=await page(env,path,null,pre)
    cors(res,204)
    assert.match(res.headers.get('Access-Control-Allow-Methods'),/GET.*PUT.*POST.*OPTIONS/)
    assert.match(res.headers.get('Access-Control-Allow-Headers'),/Authorization/i)
    assert.match(res.headers.get('Access-Control-Allow-Headers'),/If-None-Match/i)
  }
  for(const o of [other,origin+'.example',origin+'/prepdeck/','null']){
    const res=await run(env,'/api/state',{...pre,headers:{...pre.headers,Origin:o}})
    assert.equal(res.status,403)
    assert.equal(res.headers.has('Access-Control-Allow-Origin'),false)
  }
  const unsupported={...pre,headers:{...pre.headers,'Access-Control-Request-Headers':'X-Other'}}
  cors(await page(env,'/api/state',null,unsupported),403)
  assert.equal((await page(env,'/auth/logout',null,{method:'POST'})).status,403)
  const wasm=await run(env,'/prepdeck_bg.wasm')
  assert.equal(wasm.status,200)
  assert.match(wasm.headers.get('Content-Security-Policy'),/'wasm-unsafe-eval'/)
})

test('direct-only bindings accept booleans and strings and fail closed on invalid values', async t => {
  const env = setup(t)
  for (const value of [true, 'true', null, 0, 1, '', '0', 'off', 'false ', ['false'], {}]) {
    const locked = { ...env, PREPDECK_DIRECT_ONLY:value }
    const response = await page(locked,'/api/session')
    assert.equal(response.status,403)
    assert.equal(response.headers.has('Access-Control-Allow-Origin'),false)
    assert.equal((await run(locked,'/auth/login?pages=1&challenge='+bytes())).status,400)
    assert.equal((await run(locked,'/api/session')).status,200)
  }
  for (const value of [undefined, false, 'false']) {
    cors(await page({ ...env, PREPDECK_DIRECT_ONLY:value },'/api/session'),200)
  }
})

test('login validates a single S256 challenge and only redirects to the bound Pages destination', async t => {
  const env=setup(t,9999)
  for(const query of ['pages=1','pages=1&challenge=x','pages=1&challenge='+bytes()+'&challenge='+bytes()]){
    assert.equal((await run(env,'/auth/login?'+query)).status,400)
  }
  const {finish}=await start(env)
  assert.equal((await finish(env,'/auth/callback?state=invalid')).headers.get('Location'),site+'?auth=state')
  assert.equal((await finish({...env,PAGES_URL:other})).headers.get('Location'),host+'/?auth=state')
  assert.equal((await finish()).headers.get('Location'),site+'?auth=owner')
  assert.equal(await env.DB.prepare('SELECT count(*) AS n FROM pages_tickets').first('n'),0)
})

test('ticket needs exact origin and correct verifier, stores only digest, expires and redeems once', async t => {
  const env=setup(t)
  const creds=await ticketFor(env)
  const saved=await env.DB.prepare('SELECT * FROM pages_tickets').first()
  assert.equal(saved.challenge,challenge(creds.verifier))
  for(const value of [creds.ticket,creds.verifier,'stub-github-token'])assert.ok(!JSON.stringify(saved).includes(value))
  for(const value of [other,host]){
    const res=await exchange(env,creds,{Origin:value})
    assert.equal(res.status,403)
    assert.equal(res.headers.has('Access-Control-Allow-Origin'),false)
  }
  cors(await exchange(env,{...creds,verifier:bytes()}),401)
  cors(await exchange(env,creds,{'Content-Type':'text/plain'}),401)
  cors(await exchange(env,{...creds,verifier:'q'.repeat(2000)}),401)
  cors(await exchange({...env,PAGES_URL:origin+'/somewhere-else/'},creds),401)
  const both=await Promise.all([exchange(env,creds),exchange(env,creds)])
  assert.deepEqual(both.map(r=>r.status).sort(),[200,401])
  cors(await exchange(env,creds),401)
  const expired=await ticketFor(env)
  const later=Date.now()+91000
  t.mock.method(Date,'now',()=>later)
  cors(await exchange(env,expired),401)
})

test('Pages requires its own short-lived token, while Worker cookies remain same-origin only', async t => {
  const env=setup(t)
  const {finish}=await start(env,false)
  const session=(await finish()).headers.getSetCookie().find(c=>c.startsWith('__Host-quiz_session=')).split(';')[0]
  const cookie={headers:{Cookie:session}}
  assert.equal((await run(env,'/bank/catalog.json',cookie)).status,200)
  cors(await page(env,'/bank/catalog.json',null,cookie),401)
  const anon=await page(env,'/api/session',null,cookie)
  cors(anon,200)
  assert.equal((await anon.json()).user,null)
  cors(await page(env,'/api/state',session.split('=')[1]),401)
  const token=await bearer(env)
  const signed=await page(env,'/api/session',token)
  assert.equal((await signed.json()).user.id,'3001')
  assert.equal((await run(env,'/api/state',{headers:{Authorization:'Bearer '+token}})).status,401)
  assert.equal((await run(env,'/api/state',{headers:{Cookie:'__Host-quiz_session='+token}})).status,401)
  for(const bad of [{GITHUB_OWNER_ID:'42'},{SESSION_SECRET:bytes()},{PAGES_URL:origin+'/different/'}]){
    cors(await page({...env,...bad},'/api/state',token),401)
  }
  const later=Date.now()+14401000
  t.mock.method(Date,'now',()=>later)
  cors(await page(env,'/api/state',token),401)
  assert.equal((await page(env,'/api/session',token)).status,200)
})

test('authenticated Pages reads bank assets, writes API state, and can inspect errors', async t => {
  const env=setup(t)
  const token=await bearer(env)
  const file='/bank/images/'+'a'.repeat(64)+'.png'
  const asset=await page(env,file,token)
  cors(asset,200)
  assert.equal(await asset.text(),file)
  cors(await page(env,'/bank/catalog.json',token),200)
  for (const path of ['questions/course-1/01.json','solutions/course-1/100.json']) {
    cors(await page(env,'/bank/'+path,token),200)
  }
  for (const path of ['bank.sqlite','grading/course-1.json','access/aa.json','questions/course-1/1.json',
      'questions/course-1/other/01.json','images/short.png','images/'+'a'.repeat(64)+'.svg']) {
    cors(await page(env,'/bank/'+path,token),404)
  }
  cors(await page(env,'/api/state',token,{method:'POST'}),405)
  const write={method:'PUT',headers,body:JSON.stringify({version:0,value:{title:'Quiz'}})}
  const path='/api/state/attempt/mock'
  cors(await page(env,path,token,write),200)
  cors(await page(env,path,token,write),409)
  const state=await page(env,'/api/state',token)
  cors(state,200)
  assert.equal((await state.json()).records[0].value.title,'Quiz')
  assert.equal(state.headers.get('Access-Control-Expose-Headers'),'ETag')
  const tag=state.headers.get('ETag')
  assert.ok(tag)
  const unchanged=await page(env,'/api/state',token,{headers:{'If-None-Match':tag}})
  cors(unchanged,304)
  assert.equal(unchanged.headers.get('ETag'),tag)
  assert.equal(await unchanged.text(),'')
  const redirect={...env,ASSETS:{fetch:async()=>Response.redirect(other)}}
  cors(await page(redirect,file,token),404)
  const failure={...env,ASSETS:{fetch:async()=>{throw new Error('private details')}}}
  cors(await page(failure,file,token),500)
})
