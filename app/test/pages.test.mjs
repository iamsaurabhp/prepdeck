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
  'quiz.js', 'results.css', 'students.css', 'students.js', 'style.css', 'transport.js', 'ui.js',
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
  for (const f of ['assets', 'build-pages', 'local', 'db-backup', 'd1-local']) {
    const path = 'scripts/' + f + '.mjs'
    mkdirSync(join(root, 'scripts'), { recursive: true })
    copyFileSync(join(import.meta.dirname, '..', path), join(root, path))
  }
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
    cwd: root, timeout: 15000, windowsHide: true, stdio: 'pipe', encoding: 'utf8',
  })
  return { root, output, write, run, build: (...args) => run('build-pages', ...args) }
}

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
