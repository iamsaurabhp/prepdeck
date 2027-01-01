// Offline integrity and scoring audit. Do not print private question text.
import assert from 'node:assert/strict'
import {parseArgs} from 'node:util'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {bankFile,chooseBank,regular,web} from './assets.mjs'
import init,{correct} from '../web/prepdeck.js'
import {grade,mergeQuestion} from '../web/engine.js'
import {bankIntegrity} from './bank-integrity.mjs'

const {values}=parseArgs({options:{bank:{type:'string'}}})
const bank=chooseBank(values.bank)
await init({module_or_path:readFileSync(regular(web,'prepdeck_bg.wasm'))})
const read=path=>{
  assert.ok(bankFile(path),'Invalid bank path')
  const raw=readFileSync(regular(bank,path),'utf8')
  assert.ok(!/https?:\/\//i.test(raw),'Remote address in '+path)
  return JSON.parse(raw)
}
const images=new Set(),ids=new Set(),unique=new Set(),tests=new Set(),courses=new Set()
let imageReferences=0,checks=0
function inspect(item) {
  if(!item||typeof item!=='object')return
  if(Object.hasOwn(item,'images')){
    assert.ok(Array.isArray(item.images))
    for(const file of item.images){
      assert.ok(file.startsWith('images/')&&bankFile(file),'Unexpected diagram path')
      images.add(file)
      imageReferences++
    }
  }
  for(const child of Object.values(item))inspect(child)
}
const catalog=read('catalog.json')
const integrity=bankIntegrity()
for(const course of catalog.courses){
  assert.ok(!courses.has(course.id));courses.add(course.id)
  for(const t of course.tests){
    assert.ok(!tests.has(t.id));tests.add(t.id)
    const qs=read(t.questionsFile),ss=read(t.solutionsFile)
    assert.equal(qs.testId,t.id);assert.equal(ss.testId,t.id)
    assert.equal(qs.questions.length,t.questionCount)
    assert.equal(ss.solutions.length,t.questionCount)
    integrity.verifyTest(t,qs.questions,ss.solutions)
    const keys=new Map(ss.solutions.map(s=>[s.questionId,s]))
    for(const source of qs.questions){
      assert.ok(keys.has(source.id),'Missing solution for '+source.id)
      assert.ok(!ids.has(source.id),'Duplicate entry ID '+source.id)
      ids.add(source.id);unique.add(source.contentId)
      const q=mergeQuestion(source,keys.get(source.id))
      const options=q.options.map(o=>o.id)
      assert.ok(options.length>1&&options.length<=7)
      assert.equal(new Set(options).size,options.length)
      assert.equal(q.key.length,q.selectCount)
      assert.ok(q.key.length&&q.key.every(k=>options.includes(k)))
      assert.equal(grade(q,q.key),'correct')
      assert.ok(Array.isArray(q.explanation))
      for(let i=0;i<(1<<options.length);i++){
        const picks=options.filter((_,j)=>i&(1<<j)).reverse()
        assert.equal(correct(q.key.join(''),picks.join('')),grade(q,picks)==='correct',source.id)
        checks++
      }
    }
    inspect(qs);inspect(ss)
  }
}
assert.equal(integrity.finish(),unique.size,'Mismatch in distinct question count')
for(const img of images){
  const digest=createHash('sha256').update(readFileSync(regular(bank,img))).digest('hex')
  assert.equal(digest,img.slice(7,71),'Diagram checksum mismatch')
}
const audit={courses:courses.size,tests:tests.size,questionEntries:ids.size,uniqueQuestions:unique.size,images:images.size}
for(const [k,n] of Object.entries(audit))assert.equal(n,catalog.counts[k],k)
console.log('Bank verified', {...audit,imageReferences,checks})

