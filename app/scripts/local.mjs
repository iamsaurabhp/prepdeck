// Standalone, loopback-only PrepDeck. Node 24 ships with the SQLite adapter.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { join, resolve, extname, isAbsolute } from 'node:path';
import { mkdirSync, openSync, closeSync, readFileSync, writeFileSync, lstatSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { api } from '../src/api.js';
import { app, web, pages, types, chooseBank, regular, webFile, bankFile, publicFile } from './assets.mjs';
import { dailySnapshot, openLocalDatabase } from './db-backup.mjs';

const { values } = parseArgs({ options: {
  port: { type: 'string', default: '8773' }, data: { type: 'string' }, bank: { type: 'string' },
  start: { type: 'boolean' }, stop: { type: 'boolean' },
  'pages-preview': { type: 'boolean' },
} });
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port.');
if (values.data !== undefined && !isAbsolute(values.data)) throw new Error('--data requires an absolute directory.');
if (values.start && values.stop) throw new Error('Choose either --start or --stop.');
const host = '127.0.0.1:' + port;
const origin = 'http://' + host;
const bank = chooseBank(values.bank);
const data = resolve(values.data ?? join(app, '.local'));
const preview = values['pages-preview'];
const siteRoot = preview ? pages : web;
const prefix = preview ? '/prepdeck/' : '/';
const instance = createHash('sha256').update(JSON.stringify(preview ? [app, data, bank, prefix] : [app, data, bank])).digest('hex');
const control = join(data, 'local-control.key');
const log = join(data, 'server.log');
const policy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; connect-src 'self'; media-src 'self'; font-src 'self'; worker-src 'self'; manifest-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";

function preparePaths() {
  if (!lstatSync(siteRoot).isDirectory()) throw new Error('The frontend must be a regular directory.');
  regular(siteRoot, 'index.html');
  regular(bank, 'catalog.json');
  mkdirSync(data, { recursive: true });
  if (!lstatSync(data).isDirectory()) throw new Error('Expected a local data directory.');
}
function controlKey(create) {
  if (create) {
    try { writeFileSync(control, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  if (!lstatSync(control).isFile()) throw new Error('Invalid local control file.');
  const key = readFileSync(control, 'utf8');
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid local control key.');
  return key;
}

// Only a matching local installation can be reused. Never open an unrelated listener.
async function active() {
  let response;
  try {
    response = await fetch(origin + '/health', { signal: AbortSignal.timeout(2000), redirect: 'error' });
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return false;
    throw e;
  }
  const status = await response.json().catch(() => null);
  if (!response.ok || status?.app !== 'prepdeck' || !status.ready || status.instance !== instance) {
    throw new Error('The local port belongs to another app or copy of PrepDeck.');
  }
  return true;
}
async function start() {
  if (await active()) {
    dailySnapshot(data);
    return;
  }
  preparePaths();
  const fd = openSync(log, 'a', 0o600);
  const args = ['--no-warnings', import.meta.filename, '--bank', bank, '--data', data, '--port', String(port)];
  if (preview) args.push('--pages-preview');
  const child = spawn(process.execPath, args, {
    cwd: app, stdio: ['ignore', fd, fd], windowsHide: true, detached: true,
  });
  closeSync(fd);
  child.unref();
  for (let i = 0; i < 80; i++) {
    await wait(125);
    if (await active()) return;
    if (child.exitCode !== null) break;
  }
  throw new Error('Could not start PrepDeck. See ' + log);
}
async function stop() {
  if (!await active()) return;
  const response = await fetch(origin + '/_stop', {
    method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + controlKey(false) },
    redirect: 'error', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('Unable to stop the running copy of PrepDeck.');
}

function serve() {
  preparePaths();
  const token = controlKey(true);
  const DB = openLocalDatabase(data);
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const json = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    };
    const problem = (status, error) => json(status, { error });
    try {
      const method = req.method;
      const read = ['GET', 'HEAD'].includes(method);
      const site = req.headers['sec-fetch-site'];
      // Browsers can mark a link opened from another application as cross-site.
      // Only the public HTML entry page may be reached this way.
      const landing = read && ['/', prefix, prefix + 'index.html'].includes(req.url);
      if (req.headers.host !== host || !/^\/(?![\\/])/.test(req.url) ||
          (!landing && req.headers.origin !== undefined && req.headers.origin !== origin) ||
          (!landing && site !== undefined && site !== 'same-origin' && !(read && site === 'none')) ||
          (!read && req.headers.origin !== origin && site !== 'same-origin')) {
        return problem(403, 'Use the local app address.');
      }
      const url = new URL(req.url, origin);
      const path = url.pathname;
      if (url.origin !== origin) return problem(403, 'Use the local app address.');
      if (path === '/_stop') {
        if (method !== 'POST' || req.headers.authorization !== 'Bearer ' + token) return problem(403, 'Forbidden.');
        res.writeHead(204, { Connection: 'close' });
        res.end();
        server.close();
        return;
      }
      if (path === '/health' && read) return json(200, { app: 'prepdeck', ready: true, instance });
      if (path === '/api/session') {
        if (method !== 'GET') return problem(405, 'Use GET.');
        return json(200, { user: { id: 'local', login: 'Local learner' }, local: true, configured: true });
      }
      if (path.startsWith('/api/')) {
        if (!['GET', 'PUT'].includes(method)) return problem(405, 'Unsupported method.');
        // Buffer only bounded API writes so aborted and oversized uploads cannot pin memory.
        const chunks = [];
        let size = 0;
        if (method === 'PUT') {
          for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            size += chunk.length;
            if (size > 1024 * 1024 + 4096) {
              req.resume();
              return problem(413, 'Upload exceeds the size limit.');
            }
            chunks.push(chunk);
          }
        }
        const request = new Request(url, { method, headers: req.headers, body: size ? Buffer.concat(chunks) : undefined });
        const response = await api(request, { DB }, 'local');
        const bytes = Buffer.from(await response.arrayBuffer());
        res.writeHead(response.status, Object.fromEntries(response.headers));
        return res.end(bytes);
      }
      if (!read) return problem(405, 'Unsupported method.');
      if (preview && (path === '/' || path === '/prepdeck')) {
        res.writeHead(302, { Location: prefix + url.search });
        return res.end();
      }
      const privateFile = path.startsWith('/bank/');
      if (!privateFile && !path.startsWith(prefix)) return problem(404, 'File not found.');
      const name = path === prefix ? 'index.html' : path.slice(privateFile ? 6 : prefix.length);
      if (!(privateFile ? bankFile(name) : preview ? publicFile(name) : webFile(name))) return problem(404, 'File not found.');
      let bytes;
      try { bytes = await readFile(regular(privateFile ? bank : siteRoot, name)); }
      catch { return problem(404, 'File not found.'); }
      res.writeHead(200, { 'Content-Type': types[extname(name)], 'Content-Length': bytes.length });
      res.end(method === 'GET' ? bytes : undefined);
    } catch (error) {
      if (!res.headersSent) problem(500, 'Unable to complete the request.');
      else res.destroy();
    }
  });
  server.on('close', () => DB.close());
  process.once('SIGTERM', () => server.close());
  process.once('SIGINT', () => server.close());
  server.listen(port, '127.0.0.1', () => console.log('PrepDeck running at', origin + prefix));
}

try {
  if (values.start) await start();
  else if (values.stop) await stop();
  else serve();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
