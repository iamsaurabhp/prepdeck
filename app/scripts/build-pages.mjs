// Build only the public UI. Neither the private Worker dist nor the question
// bank is a source for this output. All project-relative asset URLs stay intact.
import { parseArgs } from 'node:util';
import { join, dirname } from 'node:path';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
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
if (Boolean(values.demo) === (values.api !== undefined)) {
  throw new Error('Supply --api with the HTTPS origin of your private Worker, or --demo for local preview.');
}
const origin = values.demo ? '' : apiOrigin(values.api);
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
  if (name === 'index.html') {
    // GitHub Pages has no per-site header controls. Place CSP before any resource.
    const html = bytes.toString('utf8');
    if (!html.includes('<head>')) throw new Error('Missing document head.');
    const policy = ["default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'", "img-src 'self' blob: data:", "font-src 'self'",
      "connect-src 'self'" + (origin ? ' ' + origin : ''), "manifest-src 'self'",
      "base-uri 'none'", "form-action 'self'", "object-src 'none'"].join('; ');
    bytes = Buffer.from(html.replace('<head>', '<head>\n<meta http-equiv="Content-Security-Policy" content="' + policy + '">'));
  }
  if (name.endsWith('.wasm') && !WebAssembly.validate(bytes)) throw new Error('Rebuild the Rust Wasm module first.');
  writeFileSync(join(next, name), bytes, { flag: 'wx' });
}
// Do not copy local configuration or any environment variables.
writeFileSync(join(next, 'client-config.js'), "window.PREPDECK_API = '" + origin + "';\n", { flag: 'wx' });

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
