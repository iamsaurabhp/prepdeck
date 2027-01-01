import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bankIntegrity,fingerprint} from '../scripts/bank-integrity.mjs'
const words=text=>[{text}]
function item(id='one',prompt='Pick the first letter'){
  const q={id,number:1,type:'single',selectCount:1,prompt:words(prompt),
    options:[{id:'A',body:words('Alpha')},{id:'B',body:words('Beta')}]}
  q.contentId=fingerprint(q)
  return [{id,questionCount:1},[q],[{questionId:id,correctOptionIds:['A'],explanation:words('Alpha comes first.')}]]
}
test('shared tests count once, including a forward reference',()=>{
  const a=bankIntegrity(),b=item('two')
  b[0].duplicateOf='one'
  a.verifyTest(...b);a.verifyTest(...item());assert.equal(a.finish(),1)
})
test('unmarked repeated questions and invalid aliases are refused',()=>{
  const a=bankIntegrity()
  a.verifyTest(...item());a.verifyTest(...item('two'))
  assert.throws(()=>a.finish(),/Unmarked duplicate/)
  const bad=bankIntegrity(),b=item('two','Another question')
  b[0].duplicateOf='one'
  bad.verifyTest(...item());bad.verifyTest(...b)
  assert.throws(()=>bad.finish(),/Invalid duplicate reference/)
})
test('altered answer or explanation on a shared question requires review',()=>{
  for(const change of [{correctOptionIds:['B']},{explanation:words('Different')}]) {
    const a=bankIntegrity(),b=item('two')
    b[0].duplicateOf='one';Object.assign(b[2][0],change)
    a.verifyTest(...item());assert.throws(()=>a.verifyTest(...b),/Conflicting solutions/)
  }
})
test('the question digest is recomputed and reordered choices are flagged',()=>{
  const a=bankIntegrity(),b=item('two')
  a.verifyTest(...item())
  b[1][0].options.reverse()
  assert.throws(()=>a.verifyTest(...b),/Changed question/)
  b[1][0].contentId=fingerprint(b[1][0])
  assert.throws(()=>a.verifyTest(...b),/Possible duplicate/)
})
test('per-option explanations are required if general feedback is absent',()=>{
  const a=bankIntegrity(),b=item(),s=b[2][0]
  s.explanation=[];s.optionFeedback={A:words('First')}
  assert.throws(()=>a.verifyTest(...b),/Missing explanation/)
  s.optionFeedback.B=words('Second')
  a.verifyTest(...b);assert.equal(a.finish(),1)
})
test('missing answers and empty prompts fail the build',()=>{
  const a=bankIntegrity(),b=item()
  b[2][0].correctOptionIds=['Z'];assert.throws(()=>a.verifyTest(...b),/Invalid answer key/)
  b[2][0].correctOptionIds=['A'];b[1][0].prompt=words(' ')
  assert.throws(()=>a.verifyTest(...b),/Missing prompt/)
})
