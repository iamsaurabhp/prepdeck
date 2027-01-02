import test from 'node:test'
import assert from 'node:assert/strict'
import { validContent } from '../src/content.js'

const id = 'user-a82b7c41-c02c-4512-90f9-45125a3e565f'
const diagram = 'images/' + 'a'.repeat(64) + '.webp'
const upload = '/api/images/abcdefff-0102-4301-8123-000000000000'
const course = { id, title: 'Course', examCode: 'Exam', instructor: '', pass: 75, minutes: 0 }
const practice = { id, courseId: 'c1', title: 'Test', kind: 'practice', questionCount: 0 }
const answer = (id, text) => ({ id, body: [{ text }] })
const q = {
  id, added: true, testId: 't1', number: 1, domain: 'General',
  prompt: [{ text: 'Choose an answer.' }, { text: '', images: [upload] }],
  options: [answer('A', 'One'), answer('B', 'Two')],
  type: 'single', key: ['A'], selectCount: 1, feedback: {},
  explanation: [{ text: 'A is correct.', code: false, images: [diagram] }]
}
const validQuestion = changes => validContent('question', id, { ...q, ...changes })

test('accepts editor forms and minimal built-in archive and restore overrides', () => {
  assert.equal(validContent('course', id, course), true)
  assert.equal(validContent('test', id, practice), true)
  assert.equal(validContent('test', 't1', { id: 't1', courseId: 'c1', title: 'Edited' }), true)
  for (const hidden of [true, false]) {
    assert.equal(validContent('course', 'c1', { id: 'c1', hidden }), true)
    assert.equal(validContent('test', 't1', { id: 't1', courseId: 'c1', hidden }), true)
    assert.equal(validContent('course', id, { ...course, hidden }), true)
    assert.equal(validContent('test', id, { ...practice, hidden }), true)
    assert.equal(validQuestion({ hidden }), true)
  }
})

test('rejects unrelated fields, invalid settings, bank URLs, and forged record IDs', () => {
  for (const invalid of [
    { id: 'another' }, { hidden: 'false' }, { title: '  ' }, { title: 'a'.repeat(301) },
    { pass: 0 }, { pass: 100.1 }, { minutes: 1441 }, { minutes: -1 }, { instructor: [] },
    { examCode: '' }, { tests: [] }, { role: 'admin' }, JSON.parse('{"__proto__":{"role":"admin"}}')
  ]) assert.equal(validContent('course', id, { ...course, ...invalid }), false)
  for (const invalid of [
    { courseId: '..' }, { courseId: '/api/bank' }, { kind: 'invalid' }, { questionCount: 100 },
    { path: 'https://example.org' }, { questions: '/api/bank/secrets' }, { solutions: '../keys' },
    { version: 1 }, { constructor: {} }
  ]) assert.equal(validContent('test', id, { ...practice, ...invalid }), false)
  for (const invalid of [null, [], {}, { id }, Object.create(course)]) {
    assert.equal(validContent('course', id, invalid), false)
  }
  assert.equal(validContent('attempt', id, course), false)
  assert.equal(validContent('course', '__proto__', { ...course, id: '__proto__' }), false)
})

test('accepts only course-order profiles with distinct safe IDs', () => {
  const order = { ids: [id, 'c.1', 'c2'] }
  assert.equal(validContent('profile', 'course-order', order), true)
  assert.equal(validContent('profile', 'users', order), false)
  for (const invalid of [
    { ids: 'c1' }, { ids: ['c1', 'c1'] }, { ids: ['prototype'] }, { ids: ['constructor'] },
    { ids: ['__proto__'] }, { ids: ['./index'] }, { ...order, other: 1 }
  ]) assert.equal(validContent('profile', 'course-order', invalid), false)
})

test('accepts single and multiple answers, feedback-only solutions and restored question formatting', () => {
  assert.equal(validQuestion({}), true)
  assert.equal(validQuestion({
    type: 'multiple', key: ['A', 'B'], selectCount: 2, explanation: [],
    feedback: { A: [{ text: 'Yes' }], B: [{ text: '', images: [upload] }] }
  }), true)
  const original = { ...q, id: 't1-1', contentId: 'f'.repeat(64),
    prompt: [{ text: 'Code', code: true, spans: [{ tag: 'strong', start: 0, end: 4 }] }] }
  delete original.added
  assert.equal(validContent('question', original.id, original), true)
  // Some legacy questions have duplicate choices and still need to be restorable.
  const options = [answer('A', 'One'), answer('B', 'One')]
  assert.equal(validContent('question', original.id, { ...original, options, hidden: false }), true)
  assert.equal(validQuestion({ options, hidden: false }), false)
})

test('rejects malformed questions, options and answer keys', () => {
  for (const changes of [
    { testId: '' }, { domain: '  ' }, { number: -1 }, { number: 1.2 }, { version: 2 },
    { prompt: [] }, { prompt: [{ text: ' ', images: [] }] }, { explanation: [] },
    { prompt: [{ text: 'A', spans: [{ tag: 'a', start: 0, end: 1 }] }] },
    { prompt: [{ text: 'A', code: 1 }] }, { contentId: 'x' }, { added: false },
    { options: null }, { options: [q.options[0]] }, { options: [...q.options, ...q.options] },
    { options: [q.options[0], answer('C', 'Three')] },
    { options: [q.options[0], { ...q.options[1], correct: true }] },
    { options: [q.options[0], answer('B', ' One ')] },
    { key: [] }, { key: ['A', 'A'], type: 'multiple', selectCount: 2 },
    { key: ['X'] }, { type: 'multiple' }, { selectCount: 0 },
    { feedback: { C: [{ text: 'Unknown option' }] } }, { feedback: { A: [] } },
    { feedback: JSON.parse('{"__proto__":[]}') },
    { explanation: [{ text: 'Solution', prototype: true }] }
  ]) assert.equal(validQuestion(changes), false, JSON.stringify(changes))
})

test('permits only strictly local, well-formed image references in every block type', () => {
  for (const image of [diagram, upload, ...['jpg', 'gif', 'png'].map(ext => diagram.replace('webp', ext))]) {
    assert.equal(validQuestion({ prompt: [{ text: '', images: [image] }] }), true)
  }
  for (const image of [
    'https://example.org/' + diagram, '//example.org' + upload, 'data:image/png;base64,x',
    '../' + diagram, '/api/bank/' + diagram, upload + '/..', upload + '?a=1',
    diagram.replace('webp', 'svg'), diagram + '#x', null, [diagram]
  ]) {
    const body = [{ text: 'Diagram', images: [image] }]
    assert.equal(validQuestion({ prompt: body }), false)
    assert.equal(validQuestion({ explanation: body }), false)
    assert.equal(validQuestion({ feedback: { A: body } }), false)
    assert.equal(validQuestion({ options: [q.options[0], { id: 'B', body }] }), false)
  }
})
