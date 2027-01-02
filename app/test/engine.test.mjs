import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  grade, mergeQuestion, newAttempt, pct, reviewMap, score, shuffle, summarize,
  timingState, pauseAttempt, resumeAttempt, validTiming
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

const timed = (timing, overrides={}) => newAttempt({
  mode:'mock', questions:[one], minutes:1, timing, ...overrides
}, start)

test('strict sessions and older records expire at zero while untimed sessions never expire', () => {
  const a = timed({overtime:false,canPause:false})
  assert.equal('timing' in a, false)
  assert.equal(validTiming(a), true)
  assert.equal(timingState(a, a.deadline-1).remaining, 1)
  assert.equal(timingState(a, a.deadline-1).expired, false)
  assert.equal(timingState(a, a.deadline).expired, true)
  assert.equal(timingState(a, a.deadline+day).elapsed, 60000)
  assert.equal(timingState(a, a.deadline+day).extra, 0)
  assert.equal(pauseAttempt(a, start), false)
  a.finishedAt=a.deadline
  assert.equal(timingState(a, a.deadline+day).expired, false)
  for (const mode of ['practice','mock']) {
    const untimed = timed({overtime:true,canPause:true},{minutes:0,mode})
    assert.equal('timing' in untimed, false)
    assert.deepEqual(timingState(untimed, start+day), {
      elapsed:day,remaining:0,extra:0,limit:0,paused:false,pauseMs:0,expired:false
    })
  }
})

test('pauses survive reloads and extend a strict cutoff without modifying its original deadline', () => {
  const a = timed({canPause:true})
  assert.equal(pauseAttempt(a, start+20000), true)
  assert.equal(pauseAttempt(a, start+21000), false)
  const b = JSON.parse(JSON.stringify(a))
  assert.deepEqual(timingState(b, start+day), {
    elapsed:20000,remaining:40000,extra:0,limit:60000,paused:true,pauseMs:day-20000,expired:false
  })
  assert.equal(validTiming(b), true)
  assert.equal(resumeAttempt(b, start+day), true)
  assert.equal(resumeAttempt(b, start+day+1000), false)
  assert.equal(pauseAttempt(b, start+day+30000), true)
  assert.equal(resumeAttempt(b, start+day+35000), true)
  assert.equal(b.deadline, start+60000)
  const cutoff = start+day+45000
  assert.equal(timingState(b, cutoff-1).remaining, 1)
  assert.equal(timingState(b, cutoff).expired, true)
  assert.equal(pauseAttempt(b, cutoff), false)
  b.finishedAt = cutoff
  b.updatedAt = cutoff+day
  b.score = score([one], {})
  assert.equal(validTiming(b), true)
  assert.equal(timingState(b, cutoff+day).elapsed, 60000)
  assert.equal(timingState(b, cutoff+day).expired, false)
})

test('overtime counts only active time after the limit, including pauses before and after zero', () => {
  const a = timed({canPause:true,overtime:true,pausedMs:123,pausedAt:start})
  assert.deepEqual(a.timing, {canPause:true,overtime:true,pausedMs:0,pausedAt:null})
  pauseAttempt(a, start+10000)
  resumeAttempt(a, start+30000)
  assert.equal(timingState(a, start+80000).extra, 0)
  assert.equal(timingState(a, start+80000).expired, false)
  assert.equal(timingState(a, start+80001).extra, 1)
  assert.equal(pauseAttempt(a, start+95000), true)
  assert.equal(timingState(a, start+110000).extra, 15000)
  assert.equal(resumeAttempt(a, start+120000), true)
  a.finishedAt = start+130000
  a.score = score([one], {})
  assert.deepEqual(timingState(a, start+day), {
    elapsed:85000,remaining:0,extra:25000,limit:60000,paused:false,pauseMs:45000,expired:false
  })
  assert.equal(validTiming(a), true)
  assert.equal(pauseAttempt(a, start+day), false)
  assert.equal(pauseAttempt(timed({overtime:true}), start), false)
})

test('timing validation rejects malformed options and impossible pause intervals', () => {
  const a = timed({canPause:true})
  a.updatedAt=start+70000
  const valid = changes => validTiming({...a,timing:{...a.timing,...changes}})
  for (const changes of [
    {canPause:false}, {canPause:'true'}, {overtime:1}, {other:true}, {pausedMs:0.5},
    {pausedMs:-1}, {pausedMs:70001}, {pausedAt:start-1}, {pausedAt:a.deadline},
    {pausedAt:start+70001,overtime:true}, {pausedMs:3000,pausedAt:start+2000},
    {canPause:false,pausedMs:1000,overtime:true}, {canPause:false,pausedAt:start,overtime:true}
  ]) assert.equal(valid(changes), false, JSON.stringify(changes))
  assert.equal(valid({pausedAt:a.deadline-1}), true)
  assert.equal(valid({pausedAt:a.deadline,pausedMs:1}), true)
  for (const changes of [
    {timing:null}, {deadline:null}, {deadline:start}, {mode:'practice'},
    {score:{},finishedAt:a.deadline+1}, {score:{},finishedAt:null},
    {score:{},finishedAt:a.deadline,timing:{...a.timing,pausedAt:start}}
  ]) assert.equal(validTiming({...a,...changes}), false)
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
