import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  grade, mergeQuestion, newAttempt, pct, reviewMap, score, shuffle, summarize
} from '../web/engine.js'

const one = { id: 'one', domain: 'Storage', key: ['B'], version: 0 }
const two = { id: 'two', domain: 'Storage', key: ['B', 'D'], version: 3 }
const three = { id: 'three', domain: 'Compute', key: ['C', 'F', 'G'] }
const start = Date.UTC(2026, 5, 15, 13, 30)
const day = 86400000

test('single choices distinguish unanswered questions from incorrect selections', () => {
  assert.equal(grade(one), 'skipped')
  assert.equal(grade(one, []), 'skipped')
  assert.equal(grade(one, ['B']), 'correct')
  assert.equal(grade(one, ['D']), 'wrong')
  assert.equal(grade(one, ['B', 'B']), 'wrong')
})

test('multiple choices require the exact distinct set, independent of order', () => {
  assert.equal(grade(two, ['D', 'B']), 'correct')
  assert.equal(grade(three, ['G', 'C', 'F']), 'correct')
  for (const picks of [['B'], ['B', 'C'], ['B', 'B'], ['B', 'D', 'D'], ['A', 'D', 'B']]) {
    assert.equal(grade(two, picks), 'wrong', JSON.stringify(picks))
  }
  assert.equal(grade(three, ['G', 'C']), 'wrong')
  assert.equal(grade(two, []), 'skipped')
})

test('merging keeps choices in order and preserves option-only feedback', () => {
  const q = { id: 'q', prompt: [{ text: 'Choose a letter' }], options: [{ id: 'A' }, { id: 'B' }] }
  const feedback = { A: [{ text: 'Review A' }], B: [{ text: 'Review B' }] }
  const solution = { correctOptionIds: ['A'], explanation: [], optionFeedback: feedback }
  const merged = mergeQuestion(q, solution)
  assert.deepEqual(merged, { ...q, key: ['A'], explanation: [], feedback })
  assert.equal('key' in q, false)
  assert.deepEqual(mergeQuestion(q, { correctOptionIds: ['B'], explanation: [{ text: 'B' }] }).feedback, {})
})

test('timed mocks preserve the original absolute deadline, shuffled order and pinned revisions', () => {
  const questions = [three, one, { ...two }]
  const mock = newAttempt({
    mode: 'mock', title: 'Exam 2', courseId: 'c', examCode: 'X-01', testId: 't2',
    minutes: 90, pass: 72, questions
  }, start)
  const saved = JSON.parse(JSON.stringify(mock))
  questions.reverse()
  questions[0].version = 9
  assert.deepEqual(saved.ids, ['three', 'one', 'two'])
  assert.deepEqual(saved.revisions, { two: 3 })
  assert.deepEqual(mock.revisions, saved.revisions)
  assert.equal(saved.deadline, start + 90 * 60_000)
  assert.equal(saved.deadline - (start + 17 * 60_000), 73 * 60_000)
  assert.equal(saved.createdAt, start)
  assert.equal(saved.testId, 't2')
  assert.equal(saved.pass, 72)
  assert.equal(saved.position, 0)
  assert.equal(saved.score, null)
  assert.equal(saved.finishedAt, null)
  assert.deepEqual(saved.answers, {})
  assert.deepEqual(saved.checked, [])
  assert.deepEqual(saved.flagged, [])
})

test('untimed sessions get independent IDs and independent progress', () => {
  const setup = { mode: 'practice', title: 'Study', courseId: 'c', examCode: 'X', questions: [one], pass: 80 }
  const a = newAttempt({ ...setup, minutes: 0 }, start)
  const b = newAttempt(setup, start)
  const mock = newAttempt({ ...setup, mode: 'mock', testId: 'test1', minutes: 0 }, start)
  assert.notEqual(a.id, b.id)
  assert.equal(a.testId, null)
  assert.equal(a.deadline, null)
  assert.equal(b.deadline, null)
  assert.equal(mock.deadline, null)
  a.answers.one = ['A']
  a.checked.push('one')
  a.flagged.push('one')
  assert.deepEqual(b.answers, {})
  assert.deepEqual(b.checked, [])
  assert.deepEqual(b.flagged, [])
})

test('shuffle copies the collection, preserving every question and its original options', () => {
  const pool = Object.freeze([one, two, three])
  const ordered = shuffle(pool, () => 0.999999)
  assert.deepEqual(ordered, pool)
  assert.notEqual(ordered, pool)
  const shuffled = shuffle(pool, () => 0)
  assert.deepEqual(shuffled.map(q => q.id), ['two', 'three', 'one'])
  assert.deepEqual(pool.map(q => q.id), ['one', 'two', 'three'])
  assert.deepEqual(shuffled[1].key, ['C', 'F', 'G'])
  assert.deepEqual(shuffle([]), [])
  assert.deepEqual(shuffle([one]), [one])
})

test('score includes skips in the denominator, counts each question once and groups by topic', () => {
  const missing = { id: 'q4', key: ['A'], domain: '' }
  const result = score([one, two, three, missing], { one: ['B'], two: ['D'], q4: [], other: ['G'] })
  assert.deepEqual(result, {
    correct: 1, wrong: 1, skipped: 2, total: 4,
    outcomes: { one: 'correct', two: 'wrong', three: 'skipped', q4: 'skipped' },
    byTopic: {
      Storage: { correct: 1, total: 2 }, Compute: { correct: 0, total: 1 },
      Uncategorized: { correct: 0, total: 1 }
    }
  })
  assert.equal(pct(0, 0), 0)
  assert.equal(pct(2, 3), 67)
  assert.equal(pct(result.correct, result.total), 25)
})

test('topic totals combine completed questions, prioritizing lower scores and larger samples', () => {
  const data = [
    { score: score([one, two, three], { one: ['B'], two: ['A'], three: ['G'] }) },
    { score: null },
    { score: score([one, two, { ...three, domain: 'Network' }], { one: ['B'], three: ['F'] }) },
    { score: score([three, { id: 'other', key: ['A'], domain: 'IAM' }], { other: ['A'] }) }
  ]
  assert.deepEqual(summarize(data), [
    { domain: 'Compute', total: 2, correct: 0 },
    { domain: 'Network', total: 1, correct: 0 },
    { domain: 'Storage', total: 4, correct: 2 },
    { domain: 'IAM', total: 1, correct: 1 }
  ])
  assert.deepEqual(summarize([{ score: null }]), [])
  const custom = score([{ ...one, domain: '__proto__' }], { one: ['B'] })
  assert.deepEqual(summarize([{ score: custom }]), [{ domain: '__proto__', total: 1, correct: 1 }])
})

const outcome = (daysAfterStart, picks) => ({
  finishedAt: start + daysAfterStart * day,
  score: score([one], { one: picks })
})

test('missed questions become due in one day, and a skipped retake leaves that review in place', () => {
  const missed = outcome(0, ['A'])
  const skipped = outcome(1, [])
  const open = { score: null }
  assert.equal(reviewMap([open, skipped]).size, 0)
  const wrong = { streak: 0, outcome: 'wrong', due: start + day }
  assert.deepEqual(reviewMap([missed]).get('one'), wrong)
  assert.deepEqual(reviewMap([open, skipped, missed]).get('one'), wrong)
  const corrected = outcome(2, ['B'])
  assert.deepEqual(reviewMap([corrected, skipped, missed]).get('one'), {
    streak: 1, outcome: 'correct', due: start + 5 * day
  })
})

test('spaced review follows completion time, caps the interval, and resets after a mistake', () => {
  const attempts = []
  for (const [i, interval] of [3, 7, 14, 30, 30].entries()) {
    attempts.unshift(outcome(i, ['B']))
    assert.deepEqual(reviewMap(attempts).get('one'), {
      streak: i + 1, outcome: 'correct', due: start + (i + interval) * day
    })
    assert.equal(attempts[0].finishedAt, start + i * day)
  }
  attempts.unshift(outcome(5, ['A']))
  assert.deepEqual(reviewMap(attempts).get('one'), {
    streak: 0, outcome: 'wrong', due: start + 6 * day
  })
})
