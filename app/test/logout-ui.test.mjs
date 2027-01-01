import test from 'node:test'
import assert from 'node:assert/strict'

function storage() {
  const rows = new Map()
  return {
    rows, get length() { return rows.size },
    getItem:key=>rows.get(key)??null, key:i=>[...rows.keys()][i],
    setItem:(key,value)=>rows.set(key,String(value)), removeItem:key=>rows.delete(key)
  }
}
function browser(t, disk=storage()) {
  const events = new EventTarget()
  const redirects = [], requests = []
  const location = {href:'https://learn.example/',pathname:'/',hash:'',search:'',replace:url=>redirects.push(url)}
  const sessionStorage = storage()
  Object.assign(events,{location,sessionStorage,localStorage:disk,top:events})
  const set = (name,value)=>{
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>descriptor?Object.defineProperty(globalThis,name,descriptor):delete globalThis[name])
  }
  set('window',events)
  set('location',location)
  set('localStorage',disk)
  set('sessionStorage',sessionStorage)
  const state = {user:{id:'a',role:'admin'},offline:false}
  t.mock.method(globalThis,'fetch',async (path,init={})=>{
    requests.push({path,init})
    if(path==='/api/session')return Response.json({local:false,user:state.user,configured:true},
      {headers:{'X-Prepdeck-Session-Expires':String(state.deadline||Date.now()+60000)}})
    if(path==='/bank/catalog.json')return Response.json({courses:[]})
    if(path==='/api/state')return Response.json({records:[]})
    if(state.offline)throw new Error('offline')
    if(path==='/auth/logout'||path==='https://learn.example/auth/logout'){
      return Response.json({ok:true},{status:state.logoutStatus||200})
    }
    if(path.startsWith('/api/state/'))return Response.json({record:{kind:'settings',id:'preferences',version:1,value:{}}})
    assert.fail('Unexpected request')
  })
  return {set,disk,sessionStorage,events,requests,state,redirects}
}

test('logout locks the UI synchronously, clears dialogs and remains locked until retry succeeds',async t=>{
  const h=browser(t)
  const root={innerHTML:'',replaceChildren(){this.innerHTML=''},querySelector:()=>null}
  const modal={open:true,close(){this.open=false},replaceChildren(){this.empty=true}}
  const toast={replaceChildren(){this.empty=true}}
  const retry={}
  const nodes={'#root':root,'#modal':modal,'#toast':toast,'#retry-logout':retry}
  const document=new EventTarget()
  document.querySelector=key=>nodes[key]||null
  document.body={classList:{remove(){}}}
  h.set('document',document)
  h.set('history',{replaceState(){}})
  // Simulate an existing browser session without mounting the WASM dashboard.
  h.state.user=null
  h.events.top={}
  await import('../web/app.js?signout')
  await new Promise(resolve=>setImmediate(resolve))
  const {store}=await import('../web/data.js')
  store.session={local:false,user:{role:'admin',id:'a'}}
  store.catalog={courses:[]}
  root.innerHTML='private view'
  h.state.offline=true
  document.closest=()=>({dataset:{action:'logout'}})
  document.dispatchEvent(new Event('click'))
  assert.doesNotMatch(root.innerHTML,/private view/)
  assert.equal(modal.open,false)
  assert.ok(modal.empty&&toast.empty)
  assert.equal(store.session,null)
  await new Promise(resolve=>setImmediate(resolve))
  assert.match(root.innerHTML,/Retry sign-out/)
  assert.equal(h.disk.getItem('prepdeck:pending-logout'),'a')
  assert.deepEqual(h.redirects,[])
  h.state.offline=false
  retry.onclick()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(h.disk.getItem('prepdeck:pending-logout'),null)
  assert.deepEqual(h.redirects,['https://learn.example/'])
})

test('a rejected final sync retains the scoped draft and erases the in-memory library',async t=>{
  const h=browser(t)
  const study=await import('../web/data.js?final-sync')
  h.state.deadline=Date.now()+8000
  let expiry
  await study.init(deadline=>{expiry=deadline})
  assert.equal(expiry,h.state.deadline)
  h.state.offline=true
  await assert.rejects(study.put('settings','preferences',{theme:'dark'}),/offline/)
  study.store.loading.set('test',{})
  study.store.tests.set('file',{})
  const stopped=study.closeStudy(true)
  assert.equal(study.store.session,null)
  assert.equal(study.store.catalog,null)
  await stopped
  assert.equal(study.store.rows.size+study.store.tests.size+study.store.loading.size,0)
  assert.equal(study.waiting(),false)
  assert.equal(h.disk.length,1)
  assert.equal(h.disk.key(0),'prepdeck:pending:a:settings/preferences')
  await assert.rejects(study.put('settings','preferences',{}),/session has ended/)
  h.state.offline=false
  const recovered=await import('../web/data.js?recovered')
  await recovered.init()
  assert.equal(h.disk.length,0)
})

test('an in-flight response cannot repopulate a locked study session', async t=>{
  const h=browser(t)
  const study=await import('../web/data.js?abandoned')
  await study.init()
  const ready=Promise.withResolvers()
  const started=Promise.withResolvers()
  h.requests.length=0
  t.mock.method(globalThis,'fetch',async()=>{started.resolve();return ready.promise})
  const saving=study.put('settings','preferences',{theme:'dark'})
  await started.promise
  await study.closeStudy()
  ready.resolve(Response.json({record:{kind:'settings',id:'preferences',value:{theme:'dark'},version:1}}))
  await assert.rejects(saving,/session has ended/)
  assert.equal(study.store.rows.size,0)
  assert.equal(h.disk.length,1)
})

test('direct logout is bound to the expected account and never signs out a different user',async t=>{
  const h=browser(t)
  const client=await import('../web/transport.js?direct-logout')
  await client.request('/api/session')
  h.state.logoutStatus=409
  assert.equal(await client.signOut(),false)
  const {path,init}=h.requests.at(-1)
  assert.equal(path,'/auth/logout')
  assert.equal(init.headers['X-Prepdeck-User'],'a')
  assert.equal(init.credentials,'same-origin')
  assert.equal(init.redirect,'error')
  assert.deepEqual(h.redirects,[])
})

test('Pages clears its bearer before network revocation and retries without restoring storage',async t=>{
  const h=browser(t)
  h.events.PREPDECK_API='https://learn.example'
  h.events.location.href='https://reader.example/app/'
  const client=await import('../web/transport.js?pages-logout')
  const key='prepdeck:auth:https://learn.example:https://reader.example/app/:'
  const token=crypto.randomUUID()
  h.sessionStorage.setItem(key+'token',token)
  h.state.offline=true
  await assert.rejects(client.signOut(),/offline/)
  assert.equal(h.sessionStorage.length,0)
  assert.deepEqual(h.redirects,[])
  h.state.offline=false
  await client.signOut()
  for(const {path,init} of h.requests){
    assert.equal(path,'https://learn.example/auth/logout')
    assert.equal(init.headers.get('Authorization'),'Bearer '+token)
    assert.equal(init.credentials,'omit')
  }
  assert.equal(h.requests.length,2)
  assert.equal(h.sessionStorage.length,0)
  assert.deepEqual(h.redirects,['https://reader.example/app/'])
})

test('owner and students links open admin login while a plain Worker URL stays on student sign-in',async t=>{
  const h=browser(t)
  const {loginScreen}=await import('../web/account.js')
  const controls=['student','admin'].map(mode=>({
    dataset:{mode},setAttribute(key,v){this[key]=v},classList:{toggle(){}}
  }))
  const part={replaceChildren(){},querySelector:()=>({querySelector:()=>({})}),querySelectorAll:()=>[]}
  const root={
    querySelector:sel=>sel==='.password-entry'?part:{classList:{add(){}}},
    querySelectorAll:sel=>sel==='[data-mode]'?controls:[]
  }
  t.mock.method(globalThis,'fetch',async path=>{
    assert.equal(path,'/api/admin')
    return Response.json({salt:null})
  })
  for(const hash of ['#owner','#students','#student','']){
    h.events.location.hash=hash
    await loginScreen(root,true,'')
    assert.equal(controls[1]['aria-pressed'],String(['#owner','#students'].includes(hash)))
  }
})
