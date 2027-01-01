import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app } from './assets.mjs'

// Keep developer home paths and unneeded debug symbols out of the public files.
const remap = [
  [homedir(),'/home'], [app,'/app'],
  [process.env.CARGO_HOME || join(homedir(),'.cargo'),'/cargo']
].map(([path,target])=>'--remap-path-prefix='+path+'='+target)
const custom = process.env.CARGO_ENCODED_RUSTFLAGS?.split('\x1f') ||
  process.env.RUSTFLAGS?.trim().split(/\s+/).filter(Boolean) || []
process.env.CARGO_ENCODED_RUSTFLAGS=[...custom,...remap].join('\x1f')
const bindgen = process.env.WASM_BINDGEN || 'wasm-bindgen'
function run(command, args) {
  const { error, status } = spawnSync(command, args, { cwd:app, stdio:'inherit' })
  if (error) throw error
  if (status !== 0) process.exit(status || 1)
}
run('cargo', ['build', '--manifest-path', 'rust-ui/Cargo.toml', '--release', '--locked',
  '--target', 'wasm32-unknown-unknown', '-j', '4'])
run(bindgen, ['--target', 'web', '--no-typescript', '--remove-name-section', '--remove-producers-section', '--out-dir', 'web', '--out-name', 'prepdeck',
  'rust-ui/target/wasm32-unknown-unknown/release/prepdeck.wasm'])
const bytes = readFileSync(new URL('../web/prepdeck_bg.wasm', import.meta.url))
if (!WebAssembly.validate(bytes)) throw new Error('Invalid WebAssembly output.')
console.log('Rust UI', bytes.length, 'bytes,', gzipSync(bytes).length, 'bytes gzipped.')

