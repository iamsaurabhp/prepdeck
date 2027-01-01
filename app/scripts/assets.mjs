import { join, resolve, isAbsolute, extname } from 'node:path';
import { lstatSync, realpathSync, readFileSync, existsSync } from 'node:fs';

export const app = resolve(import.meta.dirname, '..');
export const web = join(app, 'web');
export const pages = join(app, '.local', 'pages');
// GitHub Pages is public. Never use a recursive directory copy for this target.
export const publicAssets = Object.freeze([
  'index.html', 'style.css', 'account.css', 'account.js', 'focus.css', 'students.js', 'students.css', 'manifest.webmanifest', 'newsreader.woff2', 'dm-sans.woff2',
  'icon-192.png', 'icon-512.png', 'hero.svg', 'mark.svg',
  'app.js', 'backup.js', 'bricolage-grotesque.woff2', 'data.js', 'engine.js', 'figtree.woff2', 'geist.woff2', 'insights.css', 'insights.js', 'manage.js',
  'quiz.js', 'results.css', 'sw.js', 'transport.js', 'ui.js', 'prepdeck.js', 'prepdeck_bg.wasm',
]);
export function publicFile(name) {
  return name === 'client-config.js' || publicAssets.includes(name);
}
export function chooseBank(path) {
  const configured = join(app, '.local', 'bank-path.txt');
  if (path === undefined && existsSync(configured)) path = readFileSync(configured, 'utf8').trim();
  if (path !== undefined && !isAbsolute(path)) throw new Error('--bank requires an absolute folder path.');
  return resolve(path ?? join(app, '..', 'Mock Test Bank'));
}
export const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.avif': 'image/avif',
};
export function webFile(path) {
  return /^(?:[a-z0-9_-][a-z0-9_.-]*\/)*[a-z0-9_-][a-z0-9_.-]*$/i.test(path) &&
    !/^(bank|api|node_modules)\//i.test(path) && Object.hasOwn(types, extname(path));
}
export function bankFile(path) {
  return path === 'catalog.json' || /^(?:questions|solutions)\/[a-z0-9-]+\/\d{2,}\.json$/.test(path) ||
    /^images\/[a-f0-9]{64}\.(?:png|jpg|webp|gif)$/.test(path);
}
// Disallow symlinks, junctions, alternate streams and dot segments in served assets.
export function regular(root, path) {
  const expected = join(realpathSync.native(root), path);
  const file = join(root, path);
  if (!lstatSync(file).isFile() || realpathSync.native(file) !== expected) throw new Error('Invalid asset: ' + path);
  return file;
}
