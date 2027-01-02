// Build only the public UI. Neither the private Worker dist nor the question
// bank is a source for this output. All project-relative asset URLs stay intact.
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { config } from './config.mjs';
import { pages, publicAssets, regular, web } from './assets.mjs';

function apiOrigin(input) {
  // Reject credentials, query strings and non-root paths before URL can normalize them away.
  const error = new Error('Use an HTTPS origin with no credentials, path, query or fragment.');
  if (!/^https:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::\d{1,5})?\/?$/i.test(input)) throw error;
  const url = URL.parse(input);
  if (!url || url.protocol !== 'https:' || url.port === '0' || url.hostname.length > 253) throw error;
  if (!url.hostname.startsWith('[') && !url.hostname.split('.').every(
    label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
  )) throw error;
  return url.origin;
}
const { values } = parseArgs({ options: { api: { type: 'string' }, demo: { type: 'boolean' } } });
// A local preview never inherits the production launcher destination.
const target = values.api ?? (values.demo ? undefined : config.origin);
if (Boolean(values.demo) === (target !== undefined)) {
  throw new Error('Supply --api or set PREPDECK_PUBLIC_ORIGIN with the HTTPS origin of your private Worker, or --demo for local preview.');
}
const origin = values.demo ? '' : apiOrigin(target);
// Pages projects on the same hostname share an origin. Never handle a
// password, OAuth ticket, invitation, or progress data on the public site.
function launcher(target) {
  const script = `(() => {
  if (window.top !== window) return
  const target = ${JSON.stringify(target)}
  const directory = new URL('.', location.href).href
  try {
    const prefix = 'prepdeck:auth:' + target + ':' + directory + ':'
    sessionStorage.removeItem(prefix + 'token')
    sessionStorage.removeItem(prefix + 'verifier')
  } catch {}
  const route = ['#student','#students','#admin','#owner'].includes(location.hash) ? location.hash : '#owner'
  location.replace(target + '/' + route)
})()
`;
  const hash = createHash('sha256').update(script).digest('base64');
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; script-src 'sha256-${hash}'; style-src 'self'; font-src 'self'; img-src 'self'`;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Prepdeck · Certification practice and mock exams</title>
<meta name="description" content="Study for certification exams with focused practice, timed mock tests, answer explanations and personal progress tracking.">
<meta property="og:type" content="website">
<meta property="og:title" content="Prepdeck · Certification practice and mock exams">
<meta property="og:description" content="Practice questions, take timed exams and review your progress with Prepdeck.">
<meta property="og:image" content="${target}/icon-512.png">
<link rel="icon" href="./mark.svg">
<script src="./client-config.js?v=${encodeURIComponent(hash)}" integrity="sha256-${hash}"></script>
<link rel="stylesheet" href="./style.css">
</head>
<body>
  <div class="boot">
    <div class="boot-brand">
      <img src="./mark.svg" width="72" height="72" alt="">
      <h1>Prepdeck</h1>
      <p>Practice certification questions and take timed mock exams.</p>
      <div class="stack">
        <a class="btn primary" href="${target}/#owner" target="_top" rel="noreferrer">Open Prepdeck</a>
        <a class="btn" href="${target}/#student" target="_top" rel="noreferrer">User sign-in</a>
      </div>
    </div>
  </div>
</body>
</html>
`;
  return {html, script};
}
const entry = origin ? launcher(origin) : null;
const scratch = dirname(pages);
mkdirSync(scratch, { recursive: true });
if (!lstatSync(scratch).isDirectory() || !lstatSync(web).isDirectory()) {
  throw new Error('Expected real web and .local directories.');
}

// Stage an entirely new tree. Previous output (including accidental extras)
// stays outside the Pages directory and is never merged into the next build.
const stage = mkdtempSync(join(scratch, 'pages-build-'));
const next = join(stage, 'new');
const previous = join(stage, 'previous');
mkdirSync(next);
for (const name of publicAssets) {
  let bytes = readFileSync(regular(web, name));
  if (name === 'index.html' && entry) {
    bytes = Buffer.from(entry.html);
  } else if (name === 'index.html') {
    // GitHub Pages has no per-site header controls. Place CSP before any resource.
    const html = bytes.toString('utf8');
    if (!html.includes('<head>')) throw new Error('Missing document head.');
    const policy = ["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "font-src 'self'",
      "connect-src 'self'", "manifest-src 'self'",
      "base-uri 'none'", "form-action 'self'", "object-src 'none'"].join('; ');
    bytes = Buffer.from(html.replace('<head>', '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy + '">'));
  }
  if (name.endsWith('.wasm') && !WebAssembly.validate(bytes)) throw new Error('Rebuild the Rust Wasm module first.');
  writeFileSync(join(next, name), bytes, { flag: 'wx' });
}
// Do not copy local configuration or any environment variables.
writeFileSync(join(next, 'client-config.js'), entry?.script ?? "window.PREPDECK_API = '';\n", { flag: 'wx' });

const old = lstatSync(pages, { throwIfNoEntry: false });
if (old) {
  if (!old.isDirectory() || realpathSync.native(pages) !== join(realpathSync.native(scratch), 'pages')) {
    throw new Error('Unexpected Pages output path.');
  }
  renameSync(pages, previous);
}
try { renameSync(next, pages); }
catch (error) {
  if (old && !lstatSync(pages, { throwIfNoEntry: false })) renameSync(previous, pages);
  throw error;
}
console.log('Public frontend built in .local/pages/ for', origin || 'same-origin local preview only');
