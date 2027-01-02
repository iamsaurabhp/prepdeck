import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'
import { createHash } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'

const expected = [
  'account.css', 'account.js', 'app.js', 'backup.js', 'bricolage-grotesque.woff2', 'client-config.js', 'data.js', 'dm-sans.woff2', 'engine.js', 'figtree.woff2', 'focus.css', 'geist.woff2',
  'hero.svg', 'icon-192.png', 'icon-512.png', 'index.html', 'insights.css', 'insights.js', 'manage.js',
  'manifest.webmanifest', 'mark.svg', 'newsreader.woff2', 'prepdeck.js', 'prepdeck_bg.wasm',
  'quiz.js', 'results.css', 'roles.js', 'students.css', 'students.js', 'style.css', 'sw.js', 'transport.js', 'ui.js',
]
const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])

function temporaryRoot(t) {
  const parent = realpathSync.native(tmpdir())
  const root = mkdtempSync(join(parent, 'prepdeck-pages-'))
  const created = lstatSync(root, { bigint: true })
  t.after(() => {
    const current = lstatSync(root, { bigint: true })
    assert.equal(dirname(root), parent)
    assert.match(basename(root), /^prepdeck-pages-[A-Za-z0-9]{6}$/)
    assert.ok(current.isDirectory() && !current.isSymbolicLink())
    assert.equal(realpathSync.native(root), root)
    assert.ok(current.dev === created.dev && current.ino === created.ino && current.birthtimeNs === created.birthtimeNs)
    rmSync(root, { recursive: true, maxRetries: 5 })
  })
  return root
}

// Keep fixtures independent from real course content, user data and the Rust toolchain.
function fixture(t) {
  const root = temporaryRoot(t)
  const output = join(root, '.local', 'pages')
  const write = (relative, text) => {
    const path = join(root, relative)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  for (const f of ['assets', 'build-pages', 'local', 'db-backup', 'd1-local', 'config', 'configure-cloud']) {
    const path = 'scripts/' + f + '.mjs'
    mkdirSync(join(root, 'scripts'), { recursive: true })
    copyFileSync(join(import.meta.dirname, '..', path), join(root, path))
  }
  write('src/bank-paths.js', readFileSync(join(import.meta.dirname, '../src/bank-paths.js')))
  write('wrangler.jsonc', readFileSync(join(import.meta.dirname, '../wrangler.jsonc')))
  write('package.json', '{"type":"module"}')
  write('src/api.js', 'export function api(){ return Response.json({records:[]}) }')
  write('migrations/0001.sql', 'CREATE TABLE quiz (id TEXT PRIMARY KEY);')
  write('fixture-bank/catalog.json', '{"private":"fixture"}')
  for (const f of expected) write('web/' + f, 'public asset ' + f)
  write('web/index.html', '<head><script src="./client-config.js"></script><script type="module" src="./app.js"></script>')
  write('web/prepdeck_bg.wasm', wasm)
  for (const name of [
    'web/client-config.js', 'web/local-credentials.js', 'web/not-public.wasm', 'web/questions/private.json',
    'web/bank/catalog.json', 'web/answers.json', 'web/.dev.vars', 'dist/bank/solutions/private.json',
    '.local/results.sqlite', '.local/pages/preexisting.sqlite', '.local/pages/bank/secret.json',
  ]) write(name, 'private marker')
  const run = (script, ...args) => execFileSync(process.execPath, ['--no-warnings', 'scripts/' + script + '.mjs', ...args], {
    env: { ...process.env, PREPDECK_D1_ID:undefined, PREPDECK_PUBLIC_ORIGIN:undefined, PREPDECK_BANK_DIR:undefined },
    cwd: root, timeout: 15000, windowsHide: true, stdio: 'pipe', encoding: 'utf8',
  })
  return { root, output, write, run, build: (...args) => run('build-pages', ...args) }
}

test('the private cloud config resolves paths without changing source or copying unrelated settings', t => {
  const { root, write, run, output, build } = fixture(t)
  const id = '01945678-1234-4567-89ab-0123456789ab'
  const source = join(root, 'wrangler.jsonc')
  const original = readFileSync(source, 'utf8')
  const file = join(root, '.local', 'cloud', 'wrangler.jsonc')
  assert.throws(() => run('configure-cloud'), /PREPDECK_D1_ID/)
  write('.local/.env', 'PREPDECK_D1_ID=invalid\n')
  assert.throws(() => run('configure-cloud'), /PREPDECK_D1_ID/)
  write('.local/.env', [
    'PREPDECK_D1_ID=' + id,
    'PREPDECK_PUBLIC_ORIGIN=https://example.org',
    'PREPDECK_BANK_DIR="private marker"',
    'UNRELATED_SETTING="private marker"'
  ].join('\n'))
  const log = run('configure-cloud')
  const generated = readFileSync(file, 'utf8')
  const config = JSON.parse(generated)
  assert.equal(config.d1_databases[0].database_id, id)
  assert.equal(config.assets.run_worker_first, true)
  assert.equal(join(dirname(file), config.main), join(root,'src','worker.js'))
  assert.equal(join(dirname(file), config.assets.directory), join(root,'dist'))
  assert.equal(join(dirname(file), config.d1_databases[0].migrations_dir), join(root,'migrations'))
  assert.equal(readFileSync(source, 'utf8'), original)
  assert(!generated.includes('private marker') && !log.includes(id))
  build()
  for (const name of expected) {
    const bytes = readFileSync(join(output, name))
    assert.ok(!bytes.includes('private marker') && !bytes.includes(id))
  }
  const launcher = () => readFileSync(join(output,'client-config.js'), 'utf8')
  assert.match(launcher(), /https:\/\/example\.org/)
  build('--api','https://override.example.org')
  assert.match(launcher(), /https:\/\/override\.example\.org/)
  build('--demo')
  assert.doesNotMatch(launcher(), /example\.org/)
})

test('the public origin from local settings receives the same validation as the CLI', t => {
  const { build, write } = fixture(t)
  write('.local/.env', 'PREPDECK_PUBLIC_ORIGIN=https://example.org/private\n')
  assert.throws(() => build(), /HTTPS origin/)
})

test('Pages uses a fixed, integrity-checked launcher without credentials or direct data access', t => {
  const { output, build, write } = fixture(t)
  build('--api', 'https://API.Example.ORG:443/')
  const config = () => readFileSync(join(output, 'client-config.js'), 'utf8')
  const html = readFileSync(join(output, 'index.html'), 'utf8')
  const digest = createHash('sha256').update(config()).digest('base64')
  assert.ok(html.includes('integrity="sha256-' + digest + '"'))
  assert.ok(html.includes("script-src 'sha256-" + digest + "'"))
  assert.ok(html.includes("connect-src 'none'"))
  assert.ok(html.includes('href="https://api.example.org/#owner"'))
  assert.doesNotMatch(html, /app\.js|<form|<input/)
  assert.deepEqual(readdirSync(output).sort(), expected)
  for (const f of expected) assert.ok(!readFileSync(join(output, f)).includes('private marker'))
  assert.deepEqual(readFileSync(join(output, 'prepdeck_bg.wasm')), wasm)
  write('.local/pages/stale.js', 'private marker')
  build('--demo')
  assert.equal(config(), "window.PREPDECK_API = '';\n")
  assert.deepEqual(readdirSync(output).sort(), expected)
  write('web/prepdeck_bg.wasm', 'bad module')
  assert.throws(() => build('--api', 'https://api.example.org'), /Wasm module/)
  assert.deepEqual(readFileSync(join(output, 'prepdeck_bg.wasm')), wasm)
})

test('the public config refuses HTTP, credentials and disguised path, query or fragment components', t => {
  const { output, build } = fixture(t)
  build('--api', 'https://api.example.org:8443')
  const invalid = [
    'http://api.example.org', 'https://user:password@api.example.org', 'https://@api.example.org',
    'https://api.example.org/private', 'https://api.example.org/..', 'https://api.example.org/%2e',
    'https://api.example.org?key=private', 'https://api.example.org#private', 'https://api.example.org\\',
    'https://api.example.org:65536', "https://api.example.org';alert(1)",
  ]
  for (const value of invalid) assert.throws(() => build('--api', value), /HTTPS origin/)
  assert.throws(() => build(), /Supply --api/)
  assert.throws(() => build('--api', 'https://example.org', '--demo'), /Supply --api/)
  assert.ok(readFileSync(join(output, 'index.html'), 'utf8').includes('https://api.example.org:8443/#student'))
})

test('Pages forwards only known screens and never sends URL data to the sign-in site', t => {
  const { output, build } = fixture(t)
  build('--api','https://api.example.org')
  const script = readFileSync(join(output,'client-config.js'),'utf8')
  for (const hash of ['','#student','#owner','#students','#admin','#invite=invalid','#ticket=invalid','#random']) {
    const window = {}
    window.top = window
    const removed = []
    const location = { href:'https://owner.example.org/prepdeck/?legacy=1' + hash, hash,
      replace(next){ this.destination = next } }
    runInNewContext(script,{ window, location, URL, sessionStorage:{ removeItem:key=>removed.push(key) } })
    const expected = ['#student','#students','#admin'].includes(hash) ? hash : '#owner'
    assert.equal(location.destination, 'https://api.example.org/' + expected)
    assert.deepEqual(removed, ['token','verifier'].map(key =>
      'prepdeck:auth:https://api.example.org:https://owner.example.org/prepdeck/:' + key))
  }
})

async function privatePort() {
  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise(resolve => server.close(resolve))
  assert.notEqual(port, 8773)
  return String(port)
}

test('local and project-path previews deliver Wasm with the right MIME type and keep private routes at root', async t => {
  const { root, build, run, write } = fixture(t)
  build('--demo')
  write('.local/pages/unlisted.js', 'private marker')
  for (const preview of [true, false]) {
    const port = await privatePort()
    const origin = 'http://127.0.0.1:' + port
    const prefix = preview ? '/prepdeck/' : '/'
    const args = ['--port', port, '--data', join(root, 'test-data'), '--bank', join(root, 'fixture-bank')]
    if (preview) args.push('--pages-preview')
    const get = (path, options) => fetch(origin + path, options)
    run('local', '--start', ...args)
    try {
      const home = await get('/')
      assert.equal(home.url, origin + prefix)
      assert.match(home.headers.get('content-security-policy'), /script-src 'self' 'wasm-unsafe-eval'/)
      assert.match(await home.text(), /client-config\.js/)
      const module = await get(prefix + 'prepdeck_bg.wasm')
      assert.equal(module.headers.get('content-type'), 'application/wasm')
      await WebAssembly.compileStreaming(module)
      assert.equal((await (await get('/api/session')).json()).local, true)
      assert.deepEqual(await (await get('/bank/catalog.json')).json(), { private: 'fixture' })
      const crossSite = { headers: { Origin: 'https://other.example.org' } }
      assert.equal((await get(prefix, crossSite)).status, 200)
      assert.equal((await get('/api/session', crossSite)).status, 403)
      assert.equal((await get('/bank/catalog.json', crossSite)).status, 403)
      if (preview) {
        for (const path of ['/app.js', '/prepdeck/unlisted.js', '/prepdeck/api/session', '/prepdeck/bank/catalog.json']) {
          assert.equal((await get(path)).status, 404)
        }
        assert.equal(await (await get(prefix + 'client-config.js')).text(), "window.PREPDECK_API = '';\n")
      } else assert.equal((await get('/prepdeck/')).status, 404)
    } finally {
      run('local', '--stop', ...args)
    }
  }
})

// Run the real worker against isolated, in-memory FetchEvent and CacheStorage doubles.
function workerFixture() {
  const origin = 'https://study.example.org'
  const stores = new Map()
  const caches = {
    async keys() { return [...stores.keys()] },
    async delete(key) { return stores.delete(key) },
    async open(key) {
      if (!stores.has(key)) stores.set(key, new Map())
      const cache = stores.get(key)
      return {
        async match(req) { return cache.get(req.url)?.clone() },
        async put(req, response) { cache.set(req.url, response) },
      }
    },
  }
  const events = {}
  const self = { location: { origin }, addEventListener(type, fn) { events[type] = fn } }
  const context = { self, caches, Response, URL, fetch: async () => { throw new Error('offline') } }
  runInNewContext(readFileSync(join(import.meta.dirname, '../web/sw.js'), 'utf8'), context)
  async function request(path, { method = 'GET', mode = 'cors', headers } = {}) {
    const tasks = []
    let response
    events.fetch({
      request: { url: new URL(path, origin).href, method, mode, headers: new Headers(headers) },
      respondWith(result) { response = result },
      waitUntil(task) { tasks.push(task) },
    })
    const result = await response
    await Promise.all(tasks)
    return result
  }
  async function launch(version) {
    const html = '<html lang="en" data-ui-version="' + version + '">'
    context.fetch = async () => new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    assert.equal(await (await request('/', { mode: 'navigate' })).text(), html)
  }
  return { context, stores, request, launch }
}

const publicAsset = { 'X-Prepdeck-Asset': 'public' }
test('service worker navigations use a fresh build stamp and retire only old Prepdeck caches', async () => {
  const { context, stores, request, launch } = workerFixture()
  stores.set('unrelated', new Map())
  assert.equal(await request('/quiz.js'), undefined)
  for (const version of ['a'.repeat(24), 'b'.repeat(24)]) {
    await launch(version)
    let calls = 0
    context.fetch = async () => { calls++; return new Response(version, { headers: publicAsset }) }
    for (let i = 0; i < 2; i++) assert.equal(await (await request('/quiz.js')).text(), version)
    assert.equal(calls, 1)
    assert.deepEqual([...stores.keys()], ['unrelated', 'prepdeck-ui-v1-' + version])
  }
  await launch('unstamped')
  assert.equal(await request('/quiz.js'), undefined)
})

test('service worker ignores private routes, writes and non-public asset responses', async () => {
  const { context, stores, request, launch } = workerFixture()
  await launch('c'.repeat(24))
  context.fetch = async () => new Response('fixture', { headers: publicAsset })
  for (const path of [
    '/bank/catalog.json', '/bank/images/a.webp', '/api/session', '/api/state', '/auth/login',
    '/auth/callback?code=example', '/?invite=example', '/quiz.js?token=example', '/quiz.js#example',
    '/client-config.js', '/sw.js', '/folder/quiz.js', '/unknown.js', 'https://elsewhere.example.org/quiz.js',
  ]) {
    assert.equal(await request(path), undefined, path)
    assert.equal(await request(path, { mode: 'navigate' }), undefined, path)
  }
  for (const options of [{ method: 'PUT' }, { method: 'POST' }, { headers: { Authorization: 'example' } },
    { headers: { Range: 'bytes=0-99' } }, { mode: 'navigate' }]) {
    assert.equal(await request('/quiz.js', options), undefined)
  }
  assert.equal(stores.size, 0)
  for (const init of [{}, { headers: { 'X-Prepdeck-Asset': 'private' } }, { status: 403, headers: publicAsset }]) {
    context.fetch = async () => new Response('uncached', init)
    assert.equal((await request('/quiz.js')).status, init.status ?? 200)
    assert.equal([...stores.values()][0].size, 0)
  }
  const cache = [...stores.values()][0]
  cache.set('https://study.example.org/quiz.js', new Response('unmarked'))
  context.fetch = async () => new Response('public', { headers: publicAsset })
  const assets = expected.filter(f => !['client-config.js', 'index.html', 'sw.js'].includes(f))
  for (const file of assets) assert.equal(await (await request('/' + file)).text(), 'public', file)
  assert.equal(cache.size, assets.length)
})

test('service worker offers an uncached reconnect page offline and still loads online with storage disabled', async () => {
  const { context, request, launch } = workerFixture()
  const offline = await request('/index.html', { mode: 'navigate' })
  assert.equal(offline.status, 503)
  assert.equal(offline.headers.get('Cache-Control'), 'no-store')
  assert.match(await offline.text(), /Reconnect to your library/)
  const blocked = async () => { throw new Error('storage disabled') }
  for (const storage of [{ keys: blocked, open: blocked }, undefined]) {
    context.caches = storage
    await launch('d'.repeat(24))
    context.fetch = async () => new Response('online', { headers: publicAsset })
    assert.equal(await (await request('/style.css')).text(), 'online')
  }
})
