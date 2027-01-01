// The saved JSON uses SHA-256 of UTF-8 compact, sorted-key [prompt, options].
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'

function canonical(v) {
  if(Array.isArray(v))return v.map(canonical)
  if(v&&typeof v==='object')return Object.fromEntries(
    Object.keys(v).sort().map(k=>[k,canonical(v[k])]))
  return v
}
const digest=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex')
export const fingerprint=q=>digest([q.prompt,q.options])
const blocks=x=>Array.isArray(x)&&x.length>0&&x.every(b=>
  typeof b?.text==='string'&&(b.text.trim()||b.images?.length))
function normalize(block) {
  return block.code?block:{...block,text:block.text.trim().replace(/\s+/gu,' ')}
}
export function bankIntegrity(){
  const tests=new Map(),byContent=new Map(),byChoices=new Map()
  function verifyTest(test,qs,ss){
    const id=test.id
    assert.ok(test.questionCount>0 && qs.length===test.questionCount && ss.length===qs.length,'Test size mismatch '+id)
    const answers=new Map(ss.map(s=>[s.questionId,s]))
    const list=[]
    for(const [idx,q] of qs.entries()) {
      const fail=label=>label+' '+q.id
      assert.ok(q.number===idx+1 && blocks(q.prompt),'Missing prompt or invalid order '+q.id)
      const s=answers.get(q.id)
      assert.ok(s&&s.questionId===q.id,fail('Missing solution'))
      const choices=new Map(q.options.map(o=>[o.id,o.body]))
      assert.ok(choices.size>=2 && choices.size===q.options.length && q.options.every(o=>blocks(o.body)),fail('Invalid options'))
      const key=s.correctOptionIds
      assert.ok(Array.isArray(key)&&key.length>0&&key.length===q.selectCount&&
        key.length===new Set(key).size&&key.every(k=>choices.has(k))&&
        q.type===(key.length===1?'single':'multiple'),fail('Invalid answer key'))
      const feedback=s.optionFeedback||{}
      assert.ok(Object.entries(feedback).every(([k,v])=>choices.has(k)&&blocks(v)),fail('Invalid feedback'))
      assert.ok(Array.isArray(s.explanation)&&(s.explanation.length?blocks(s.explanation):
        [...choices.keys()].every(k=>blocks(feedback[k]))),fail('Missing explanation'))
      const hash=fingerprint(q)
      assert.ok(q.contentId===hash,fail('Changed question or option order'))
      const answer=digest([[...key].sort(),s.explanation,feedback])
      assert.ok(!byContent.has(hash)||byContent.get(hash)===answer,fail('Conflicting solutions'))
      byContent.set(hash,answer)
      const choiceHashes=q.options.map(o=>digest(o.body.map(normalize)))
      const sig=digest([q.prompt.map(normalize),choiceHashes.sort()])
      assert.ok(!byChoices.has(sig)||byChoices.get(sig)===hash,fail('Possible duplicate with different formatting or order'))
      byChoices.set(sig,hash)
      list.push(hash)
    }
    assert.equal(new Set(list).size,list.length,'Repeated question in '+id)
    assert.ok(!tests.has(id),'Duplicate test ID '+id)
    tests.set(id,{list,duplicateOf:test.duplicateOf||null})
  }
  function finish(){
    const owners=new Map()
    for(const [id,{list,duplicateOf}] of tests) {
      if(duplicateOf){
        const original=tests.get(duplicateOf)
        assert.ok(original && !original.duplicateOf && digest(list)===digest(original.list),'Invalid duplicate reference '+id)
        continue
      }
      for(const hash of list){
        assert.ok(!owners.has(hash),'Unmarked duplicate between '+owners.get(hash)+' and '+id)
        owners.set(hash,id)
      }
    }
    return owners.size
  }
  return {verifyTest,finish}
}
