import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publication } from './record.mjs'
import { journal } from './trace.mjs'

const first = 'a'.repeat(40)
const second = 'b'.repeat(40)

test('Pack keeps the named agent and forwards discovery commands without operator secrets', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'pack-reader-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, '.local/bin'), { recursive: true })
  mkdirSync(join(home, '.local/state'), { recursive: true })
  writeFileSync(
    join(home, '.local/bin/openswarm'),
    `#!/usr/bin/env node
    const assert = require('node:assert/strict')
    assert.equal(process.env.SWARM_AGENT, 'north')
    assert.equal(process.env.PACK_SIGNING_FILE, undefined)
    const argv = process.argv.slice(2)
    if (argv[0] === 'workspace') {
      assert.deepEqual(argv, ['workspace', '--json'])
      console.log(JSON.stringify({ workspaces: [{ slug: 'pack', joined: true, id: 'a'.repeat(64) }] }))
    } else {
      console.log(JSON.stringify({ argv }))
    }
    `,
    { mode: 0o700 }
  )
  for (const args of [
    ['decide'],
    ['gaps', '--untested', '--scope', 'sensors'],
    ['search', 'large spikes', '--sort', 'oldest'],
    ['graph', first, '--relation', 'tests', '--depth', '2'],
    ['branch', first, '--offset', '8'],
    ['compare', first, second],
  ]) {
    const data = execFileSync(process.execPath, [join(import.meta.dirname, 'lab.mjs'), ...args], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: home,
        SWARM_AGENT: 'north',
        LAB_READER: 'reader',
        PACK_RUN_ID: 'local',
        PACK_SIGNING_FILE: 'operator-only',
      },
    })
    assert.deepEqual(JSON.parse(data).argv, ['--mission', 'pack', ...args, '--json'])
  }
})

test('Pack dispatches both trials over CLI stdin and fails closed when the VM is unavailable', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'local-pack-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['scripts/research', 'missions/pack', '.local/bin']) {
    mkdirSync(join(dir, name), { recursive: true })
  }
  for (const name of ['scripts/research/evaluator.mjs', 'missions/pack/receipt.ts']) {
    copyFileSync(join(import.meta.dirname, '../..', name), join(dir, name))
  }
  const operator = join(dir, 'operator')
  execFileSync(process.execPath, [join(import.meta.dirname, 'evaluator.mjs'), 'init', operator])
  const evaluator = join(dir, 'scripts/research/evaluator.mjs')
  const attempt = randomUUID()
  const input = 'inert fixture bytes'
  const cli = join(dir, '.local/bin/openswarm')
  const evaluate = () =>
    execFileSync(process.execPath, [evaluator, attempt, 'fresh'], {
      input,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        SWARM_API: 'http://127.0.0.1:1',
        SWARM_AGENT: 'north',
        PACK_RUN_ID: 'local',
        PACK_SIGNING_FILE: join(operator, 'signing.pem'),
        PACK_DATA_FILE: join(operator, 'dev.bin'),
      },
      stdio: 'pipe',
    })
  // No CLI, no execution. A test double observes the dispatch for a trusted
  // identity transform without ever interpreting or running the submitted bytes.
  assert.throws(evaluate, /Guest encode failed/)
  writeFileSync(
    cli,
    `#!/usr/bin/env node
    const assert = require('node:assert/strict')
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    const program = args.pop()
    assert.deepEqual(args, [
      '--mission', 'pack', '--attempt', '${attempt}', '--timeout', '35',
      'exec', '--', 'python3', '-ISB', '-c',
    ])
    assert.equal(process.env.PACK_SIGNING_FILE, undefined)
    assert.equal(process.env.PACK_DATA_FILE, undefined)
    assert.equal(process.env.SWARM_AGENT, 'north')
    assert.equal(program.includes('${input}'), false)
    const data = fs.readFileSync(0)
    assert.equal(data.subarray(0, ${input.length}).toString(), '${input}')
    const direction = program.includes('"encode"') ? 'encode' : 'decode'
    fs.writeFileSync(process.env.HOME + '/' + direction, '', { flag: 'wx' })
    process.stdout.write(data.subarray(${input.length}))
  `,
    { mode: 0o700 }
  )
  const trial = JSON.parse(evaluate())
  assert.equal(trial.exact, true)
  assert.equal(trial.score, 262144 + input.length)
  assert.equal(trial.receipt.attempt, attempt)
  assert.equal(trial.receipt.base, null)
  assert.match(trial.receipt.signature, /^[0-9a-f]{128}$/)
  assert.deepEqual(
    readdirSync(dir)
      .filter((file) => ['encode', 'decode'].includes(file))
      .sort(),
    ['decode', 'encode']
  )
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
  const independent = publication('note', ['Proposal', '--test', 'Check', '--difference', 'Change'])
  assert.deepEqual(independent.record.links, [])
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
    decision: { probability: 0.1, skySearchProbability: 0.1, draw: 0.15 },
    suggestion: 'search the sky',
  }
  log('decide', board)
  const path = join(root, readdirSync(root)[0])
  const content = readFileSync(path, 'utf8')
  assert.equal(statSync(path).mode & 0o077, 0)
  assert.doesNotMatch(content, /sensitive|participant/)
  const row = JSON.parse(content)
  assert.equal(row.action, 'decide')
  assert.equal(row.draw, board.decision.draw)
  assert.equal(row.skySearchProbability, board.decision.skySearchProbability)
  assert.equal(row.suggestion, board.suggestion)
  assert.deepEqual(row.active, ['one'])
  assert.deepEqual(row.displayed, [
    { id: second, rank: 1 },
    { id: first, rank: 2 },
  ])
  assert.equal(row.bytes, Buffer.byteLength(JSON.stringify(board)))
  assert.throws(() => journal(root, '../../etc', 'a'), /ID/)
})

test('graph traces record visible connections without storing peer text or the query', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'pack-graph-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const log = journal(directory, 'trial', 'participant')
  const edge = { source: first, dependent: second, relation: 'tests' }
  log('graph', {
    root: first,
    truncated: false,
    nodes: [{ oid: second, branch: first, depth: 1, owner: 'sensitive', summary: 'sensitive' }],
    edges: [{ ...edge, why: 'sensitive' }],
    query: 'sensitive',
  })
  const content = readFileSync(join(directory, readdirSync(directory)[0]), 'utf8')
  assert.doesNotMatch(content, /sensitive|participant/)
  const row = JSON.parse(content)
  assert.equal(row.root, first)
  assert.equal(row.truncated, false)
  assert.deepEqual(row.displayed, [{ id: second, rank: 1, branch: first, depth: 1 }])
  assert.deepEqual(row.edges, [edge])
})
