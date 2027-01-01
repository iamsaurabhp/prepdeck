import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import init,{correct,mount_app,set_page} from '../web/prepdeck.js'
import {grade,installGrader,score} from '../web/engine.js'

const bytes=readFileSync(new URL('../web/prepdeck_bg.wasm',import.meta.url))
await init({module_or_path:bytes})

test('the packaged module has the SPA exports, no developer paths and no debug name section',()=>{
  assert.equal(typeof mount_app,'function')
  assert.equal(typeof set_page,'function')
  assert.equal(WebAssembly.Module.customSections(new WebAssembly.Module(bytes),'name').length,0)
  for(const path of ['C:\\Users\\','/Users/','/home/runner/'])assert.ok(!bytes.includes(path))
  assert.ok(gzipSync(bytes).length<180*1024)
})

test('the compiled Rust scorer agrees with the reference for every combination of seven options',()=>{
  const sets=Array.from({length:128},(_,i)=>[...'ABCDEFG'].filter((_,k)=>i&(1<<k)))
  for(const key of sets.slice(1)) for(const picks of sets) {
    const result=grade({key},picks)
    assert.equal(correct(key.join(''),picks.toReversed().join('')),result==='correct')
  }
  assert.equal(correct('BC','BB'),false)
  assert.equal(correct('A','a'),false)
  assert.equal(correct('',''),false)
  assert.equal(correct('AZ','ZA'),true)
  installGrader(correct)
  const result=score([{id:'one',key:['B','A']},{id:'two',key:['A']},{id:'three',key:['D']}],
    {one:['A','B'],two:['C']})
  assert.deepEqual(result.outcomes,{one:'correct',two:'wrong',three:'skipped'})
})

