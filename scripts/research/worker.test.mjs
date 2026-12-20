import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publication } from './record.mjs'
import { journal } from './trace.mjs'

const first = 'a'.repeat(40)
const second = 'b'.repeat(40)

test('local Pack runs encode and decode in separate folders without signing variables', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'local-pack-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const evaluator = join(import.meta.dirname, 'evaluator.mjs')
  const operator = join(dir, 'operator')
  execFileSync(process.execPath, [evaluator, 'init', operator])
  const scratch = mkdtempSync(join(dir, 'scratch-'))
  const input = `import os
def encode(data):
    assert os.path.samefile(os.getcwd(), os.environ["HOME"])
    assert "PACK_SIGNING_FILE" not in os.environ and "PACK_DATA_FILE" not in os.environ
    open("scratch", "x").close()
    return data
decode = encode
`
  const result = execFileSync(process.execPath, [evaluator, randomUUID(), first], {
    input,
    env: {
      PATH: process.env.PATH,
      TMPDIR: scratch,
      PACK_RUN_ID: 'local',
      PACK_SIGNING_FILE: join(operator, 'signing.pem'),
      PACK_DATA_FILE: join(operator, 'dev.bin'),
    },
  })
  const trial = JSON.parse(result)
  assert.equal(trial.exact, true)
  assert.equal(trial.score, 262144 + input.length)
  assert.deepEqual(readdirSync(scratch), [])
})

test('an intermediate note preserves distinct choices of inputs and method tags', () => {
  const draft = publication('note', [
    'Test the spike filter',
    '--difference',
    'Separate spikes',
    '--test',
    'Compare bit counts',
    '--tag',
    'spike',
    '--uses',
    first,
    '--why',
    'Retain the predictor',
    '--uses',
    second,
    '--why',
    'Swap the flag bit',
  ])
  assert.equal(draft.complete, false)
  assert.deepEqual(draft.record.tags, ['spike'])
  assert.deepEqual(draft.record.links, [
    { target: first, relation: 'builds_on', why: 'Retain the predictor' },
    { target: second, relation: 'builds_on', why: 'Swap the flag bit' },
  ])
})
test('a proposal names its closest work and a result records its explicit test', () => {
  const note = publication('note', [
    'Alternative',
    '--uses',
    first,
    '--why',
    'Same data',
    '--difference',
    'Code increments',
    '--test',
    'Compare payloads',
  ])
  assert.deepEqual(note.record.metadata, {
    difference: 'Code increments',
    test: 'Compare payloads',
  })
  const result = publication('post', [
    'codec.py',
    'Measured',
    '--tests',
    second,
    '--reason',
    'Compared packets',
  ])
  assert.deepEqual(result.record.links, [
    { relation: 'tests', target: second, why: 'Compared packets' },
  ])
  assert.throws(
    () =>
      publication('note', [
        'Proposal',
        '--difference',
        'Other',
        '--uses',
        first,
        '--why',
        'Shared inputs',
      ]),
    /test/
  )
  assert.throws(
    () => publication('note', ['Proposal', '--test', 'Check', '--difference', 'Change']),
    /--uses/
  )
  assert.throws(() => publication('note', ['Proposal', '--tests', first]), /Only results/)
})

test('the publication command rejects a separate direction flag', () => {
  assert.throws(
    () => publication('post', ['codec.py', 'Test', '--direction', 'Predict']),
    /direction/
  )
})

test('missing, duplicate and template reasons cannot enter new records', () => {
  const base = ['Need a reason', '--uses', first]
  assert.throws(() => publication('failure', base), /--why/)
  assert.throws(
    () =>
      publication('note', [...base, '--why', 'Used the cited experiment in designing this trial.']),
    /separately/
  )
  assert.throws(
    () =>
      publication('note', [...base, '--why', 'Used bits', '--uses', second, '--why', 'Used bits.']),
    /separately/
  )
})
test('verification and corrections keep the declared target distinct from the current base', () => {
  const check = publication('verify', [
    first,
    'copy.txt',
    'Exact rerun',
    '--reason',
    'Rechecked the large deviation case',
    '--complete',
  ])
  assert.equal(check.verify, first)
  assert.equal(check.record.links[0].relation, 'verifies')
  assert.equal(check.complete, true)
  const correction = publication('correct', [
    second,
    'Clamp predictions',
    '--reason',
    'Predicted sample out of range',
    '--source',
    'fixed.py',
  ])
  assert.equal(correction.verify, undefined)
  assert.equal(correction.record.links[0].relation, 'corrects')
  assert.equal(correction.source, 'fixed.py')
  assert.throws(() => publication('dispute', [first, 'Different result']), /rationale/)
})
test('local traces retain ordered exposures without copying text, paths, signatures or raw credentials', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pack-trace-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const log = journal(root, 'trial', 'participant')
  const board = {
    items: [{ oid: second, summary: 'sensitive text' }, { oid: first }],
    active: [{ id: 'one', intent: 'sensitive intent' }],
    path: 'sensitive directory',
    signature: 'sensitive signature',
    token: 'sensitive token',
    key: 'sensitive key',
    decision: { probability: 0.6, sample: 10, draw: 0.2 },
    suggestion: 'explore',
  }
  log('decide', board)
  const path = join(root, readdirSync(root)[0])
  const content = readFileSync(path, 'utf8')
  assert.equal(statSync(path).mode & 0o077, 0)
  assert.doesNotMatch(content, /sensitive|participant/)
  const row = JSON.parse(content)
  assert.equal(row.action, 'decide')
  assert.equal(row.draw, board.decision.draw)
  assert.equal(row.suggestion, board.suggestion)
  assert.deepEqual(row.active, ['one'])
  assert.deepEqual(row.displayed, [
    { id: second, rank: 1 },
    { id: first, rank: 2 },
  ])
  assert.equal(row.bytes, Buffer.byteLength(JSON.stringify(board)))
  assert.throws(() => journal(root, '../../etc', 'a'), /ID/)
})
