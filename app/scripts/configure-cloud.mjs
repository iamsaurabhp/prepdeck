// Render a private Wrangler config for this deployment, never edit source.
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, relative, resolve, sep } from 'node:path'
import { app, local, config } from './config.mjs'

if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(config.databaseId ?? '')) {
  throw new Error('Set PREPDECK_D1_ID to the existing D1 database UUID. See env.example.')
}
const template = JSON.parse(readFileSync(join(app, 'wrangler.jsonc'), 'utf8'))
const [db] = template.d1_databases
if (template.d1_databases.length !== 1 || db.binding !== 'DB' ||
    db.database_id !== 'REPLACE_WITH_D1_DATABASE_ID' ||
    template.assets.run_worker_first !== true || template.vars.PREPDECK_DIRECT_ONLY !== 'true') {
  throw new Error('Expected the direct-only Worker template with the private DB binding.')
}

const folder = join(local, 'cloud')
mkdirSync(folder, { recursive:true })
if (!lstatSync(folder).isDirectory()) throw new Error('Expected a private cloud config directory.')
// Wrangler resolves paths from the location of its config, not the shell.
const rebase = path => relative(folder, resolve(app, path)).split(sep).join('/')
template.$schema = rebase(template.$schema)
template.main = rebase(template.main)
template.assets.directory = rebase(template.assets.directory)
db.migrations_dir = rebase(db.migrations_dir)
db.database_id = config.databaseId

const temp = join(folder, randomUUID() + '.tmp')
const target = join(folder, 'wrangler.jsonc')
writeFileSync(temp, JSON.stringify(template, null, 2) + '\n', {flag:'wx', mode:0o600})
try {
  renameSync(temp, target)
} catch (err) {
  unlinkSync(temp)
  throw err
}
console.log('Prepared .local/cloud/wrangler.jsonc for the configured D1 binding.')
