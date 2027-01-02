// One online document request selects the exact public build on every launch.
// A worker restart without a navigation is a cache miss, never an old release.
const prefix = 'prepdeck-ui-v1-'
let active = ''
const files = new Set([
  'account.css','account.js','app.js','backup.js','bricolage-grotesque.woff2',
  'data.js','dm-sans.woff2','engine.js','figtree.woff2','focus.css','geist.woff2',
  'hero.svg','icon-192.png','icon-512.png','insights.css','insights.js','manage.js',
  'manifest.webmanifest','mark.svg','newsreader.woff2','prepdeck.js','prepdeck_bg.wasm',
  'quiz.js','results.css','roles.js','students.css','students.js','style.css','transport.js','ui.js'
])

function offline() {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Reconnect to Prepdeck</title><style>
    :root{color-scheme:light dark}body{display:grid;place-items:center;min-height:90vh;margin:0;font:16px/1.5 system-ui}
    main{max-width:24rem;padding:24px}h1{font:600 2rem/1.15 Georgia,serif}
    a{display:inline-block;background:#3d4ca3;color:white;border-radius:9px;padding:12px 20px;text-decoration:none}
    </style></head><body><main><strong>Prepdeck</strong><h1>Reconnect to your library</h1>
    <p>Check your connection or restart the local app, then try again.</p>
    <a href="./">Try again</a></main></body></html>`, {status:503,headers:{
      'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex',
      'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
    }})
}

async function navigation(event) {
  let response
  try { response = await fetch(event.request) } catch { return offline() }
  active = ''
  if (response.status !== 200 || response.redirected || !response.headers.get('Content-Type')?.startsWith('text/html')) return response
  const html = await response.clone().text().catch(() => '')
  const stamp = html.match(/<html lang="en" data-ui-version="([a-f0-9]{24})">/)
  if (stamp) {
    active = prefix + stamp[1]
    event.waitUntil(Promise.resolve().then(() => caches.keys()).then(keys => Promise.all(keys
      .filter(key => key.startsWith(prefix) && key !== active)
      .map(key => caches.delete(key)))).catch(() => {}))
  }
  return response
}

async function asset(event, name) {
  const req = event.request
  let cache
  try {
    cache = await caches.open(name)
    const hit = await cache.match(req)
    if (hit && hit.headers.get('X-Prepdeck-Asset') === 'public') return hit
  } catch { /* Storage can be disabled or full. */ }
  const response = await fetch(req)
  if (cache && name === active && response.status === 200 && !response.redirected &&
      response.headers.get('X-Prepdeck-Asset') === 'public') {
    event.waitUntil(cache.put(req, response.clone()).catch(() => {}))
  }
  return response
}

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET' || req.headers.has('Authorization') || req.headers.has('Range')) return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || url.search || url.hash) return
  if (req.mode === 'navigate') {
    if (url.pathname === '/' || url.pathname === '/index.html') event.respondWith(navigation(event))
    return
  }
  if (active && files.has(url.pathname.slice(1))) event.respondWith(asset(event, active))
})
