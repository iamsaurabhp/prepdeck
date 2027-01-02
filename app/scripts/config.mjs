// Build-machine settings only. Never load arbitrary .env values into the
// process, Wrangler bindings, or browser configuration.
import { lstatSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'

export const app = resolve(import.meta.dirname, '..')
export const local = join(app, '.local')

function localSettings() {
  const directory = lstatSync(local, { throwIfNoEntry:false })
  if (!directory) return {}
  if (!directory.isDirectory()) throw new Error('Expected a local settings directory.')
  const path = join(local, '.env')
  const file = lstatSync(path, { throwIfNoEntry:false })
  if (!file) return {}
  if (!file.isFile() || file.size > 16384) throw new Error('Invalid .local/.env file.')
  return parseEnv(readFileSync(path, 'utf8'))
}

const settings = localSettings()
const setting = key => (process.env[key] ?? settings[key] ?? '').trim() || undefined

export const config = Object.freeze({
  bank: setting('PREPDECK_BANK_DIR'),
  origin: setting('PREPDECK_PUBLIC_ORIGIN'),
  databaseId: setting('PREPDECK_D1_ID')
})
