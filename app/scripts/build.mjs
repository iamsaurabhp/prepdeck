// Build the private Worker asset directory offline. Never copy the whole project.
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync,
  lstatSync, renameSync, realpathSync } from 'node:fs';
import { app, web, chooseBank, webFile, bankFile, regular, publicAssets } from './assets.mjs';

const { values } = parseArgs({ options: { bank: { type: 'string' } } });
const bank = chooseBank(values.bank);
const dist = join(app, 'dist');
const scratch = join(app, '.local');
mkdirSync(scratch, { recursive: true });
if (lstatSync(scratch).isSymbolicLink()) throw new Error('The build folder cannot be a link.');
const stage = mkdtempSync(join(scratch, 'build-'));
const site = join(stage, 'new');
mkdirSync(site);

function copy(root, path) {
  const privateFile = root === bank;
  if (!(privateFile ? bankFile(path) : webFile(path))) throw new Error('Refusing unexpected asset ' + path);
  const bytes = readFileSync(regular(root, path));
  const output = join(site, privateFile ? 'bank' : '', path);
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, bytes, { flag: 'wx' });
  return bytes;
}
// Change the public cache namespace automatically, including when only a
// nested JS import, font or Wasm file changes. No bank or user data is hashed.
const revision = createHash('sha256');
for (const name of publicAssets) revision.update(name).update(copy(web, name));
const shell = join(site, 'index.html');
const markup = readFileSync(shell, 'utf8');
if (!markup.includes('<html lang="en">')) throw new Error('Missing app language marker.');
writeFileSync(shell, markup.replace('<html lang="en">',
  '<html lang="en" data-ui-version="' + revision.digest('hex').slice(0,24) + '">'));
writeFileSync(join(site,'client-config.js'), "window.PREPDECK_API = '';\n");
if (!existsSync(join(site, 'index.html'))) throw new Error('The web app is missing index.html.');
const catalog = JSON.parse(copy(bank, 'catalog.json'));
// The bank is private. The Worker checks image grants against an internal
// index, including diagrams used by several different courses or questions.
const images = new Map();
let count = 0;
function collectImages(value, testId, questionId) {
  if (!value || typeof value !== 'object') return;
  if (Object.hasOwn(value, 'images')) {
    for (const path of value.images) {
      if (typeof path !== 'string' || !path.startsWith('images/') || !bankFile(path)) throw new Error('Invalid image path.');
      if (!images.has(path)) images.set(path, new Map());
      images.get(path).set(questionId, testId);
    }
  }
  for (const part of Object.values(value)) collectImages(part, testId, questionId);
}
// Only the Worker may read these grading keys. Keep one compact asset per
// course so a mixed mock does not require downloading every solution file.
const grading = join(site, 'bank', 'grading');
mkdirSync(grading);
for (const course of catalog.courses) {
  if (!/^[a-z0-9-]+$/.test(course.id)) throw new Error('Invalid course ID.');
  const keys = Object.create(null);
  for (const test of course.tests) {
    indexTest(course, test, keys);
    count++;
  }
  writeFileSync(join(grading, course.id + '.json'), JSON.stringify({ courseId: course.id, questions: keys }), { flag: 'wx' });
}
function indexTest(course, test, keys) {
  const pending = new Map();
  for (const key of ['questions', 'solutions']) {
    const path = test[key + 'File'];
    if (typeof path !== 'string' || !path.startsWith(key + '/' + course.id + '/')) throw new Error('Invalid test path.');
    const data = JSON.parse(copy(bank, path));
    if (data.testId !== test.id || data[key].length !== test.questionCount) throw new Error('Mismatched test ' + test.id);
    for (const item of data[key]) {
      const questionId = key === 'questions' ? item.id : item.questionId;
      if (!questionId) throw new Error('Missing question ID in ' + path);
      collectImages(item, test.id, questionId);
      if (key === 'questions') {
        if (pending.has(questionId) || Object.hasOwn(keys, questionId)) throw new Error('Duplicate question ID in ' + path);
        pending.set(questionId,item);
      } else {
        const q = pending.get(questionId);
        if (!q) throw new Error('Unexpected solution in ' + path);
        const options = q.options.map(o => o.id);
        const correct = item.correctOptionIds;
        if (new Set(options).size !== options.length || !Array.isArray(correct) || !correct.length ||
            new Set(correct).size !== correct.length || correct.some(id => !options.includes(id))) {
          throw new Error('Invalid grading key in ' + path);
        }
        keys[questionId] = [test.id, q.domain || 'Uncategorized', correct, options];
        pending.delete(questionId);
      }
    }
  }
  if (pending.size) throw new Error('Missing solutions in ' + test.id);
}
if (count !== catalog.counts.tests || images.size !== catalog.counts.images) throw new Error('Incomplete bank.');
const shards = new Map();
for (const [path, references] of images) {
  if (createHash('sha256').update(copy(bank, path)).digest('hex') !== path.slice(7, 71)) {
    throw new Error('Image checksum mismatch: ' + path);
  }
  const shard = path.slice(7, 9);
  if (!shards.has(shard)) shards.set(shard, {});
  shards.get(shard)[path] = [...references];
}
// /bank/access/* is deliberately absent from the Worker's external routes.
mkdirSync(join(site, 'bank', 'access'));
for (const [shard, entries] of shards) {
  writeFileSync(join(site, 'bank', 'access', shard + '.json'), JSON.stringify(entries), { flag: 'wx' });
}

// Validate the staged bytes, including scoring, before touching the previous build.
execFileSync(process.execPath, [join(app, 'scripts', 'verify-bank.mjs'), '--bank', join(site, 'bank')],
  { stdio: 'inherit', windowsHide: true });
// Keep earlier builds out of dist. Preserve unrelated user files, even in a prior build.
const archive = join(stage, 'previous-dist');
if (existsSync(dist)) {
  if (!lstatSync(dist).isDirectory() || realpathSync.native(dist) !== join(realpathSync.native(app), 'dist')) {
    throw new Error('Refusing to replace an unexpected dist path.');
  }
  renameSync(dist, archive);
}
try { renameSync(site, dist); }
catch (error) {
  if (existsSync(archive) && !existsSync(dist)) renameSync(archive, dist);
  throw error;
}
if (existsSync(archive)) console.log('Previous build retained in', archive);
console.log('Ready for authenticated Worker deployment:', count, 'tests and', images.size, 'images.');
