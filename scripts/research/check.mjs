// Disposable integration check. No agent, optimization, or unseen measurement.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const {
  COMPOSE_PROJECT_NAME,
  PACK_EVALUATOR,
  PACK_RUN_ID,
  PACK_SIGNING_FILE,
  PACK_DATA_FILE,
  PATH,
} = process.env
assert.match(
  COMPOSE_PROJECT_NAME ?? '',
  /^openswarm-check-[a-z0-9-]+$/,
  'Use a disposable openswarm-check-* stack'
)
assert.ok(PACK_RUN_ID && PACK_EVALUATOR && PACK_SIGNING_FILE && PACK_DATA_FILE)
const compose = (...args) =>
  execFileSync('docker', ['compose', '--profile', 'full', ...args], { encoding: 'utf8' }).trim()
const port = compose('port', 'app', '3333')
assert.match(port, /^127\.0\.0\.1:[0-9]+$/)
const api = 'http://' + port
const scratch = mkdtempSync(join(tmpdir(), 'pack-check-'))
const work = join(homedir(), '.codex', 'worktrees', 'research-' + randomUUID())
const cli = resolve(import.meta.dirname, '../../build/cli/git_swarm.js')
const lab = join(import.meta.dirname, 'lab.mjs')

function client(reader) {
  const token = compose('exec', '-T', 'app', 'node', 'ace', 'swarm:token', reader)
  if (!token.startsWith('oat_')) throw new Error('Missing local token')
  const env = {
    PATH,
    HOME: homedir(),
    SWARM_API: api,
    LAB_READER: reader,
    SWARM_TOKEN: token,
    PACK_EVALUATOR,
    PACK_RUN_ID,
    PACK_SIGNING_FILE,
    PACK_DATA_FILE,
  }
  function call(script, cwd, ...args) {
    const child = spawnSync(process.execPath, [script, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 240000,
    })
    if (child.status !== 0)
      throw new Error(reader + ' ' + args[0] + ': ' + child.stderr.slice(-500))
    return JSON.parse(child.stdout)
  }
  const repo = call(cli, scratch, 'join', 'pack', '--dir', reader, '--json')
  return {
    ...repo,
    run: (...args) => call(lab, repo.path, ...args),
    at: (attempt, ...args) => call(lab, attempt.path, ...args),
    board: async () => {
      const response = await fetch(api + '/api/v1/missions/pack/explore', {
        headers: { authorization: 'Bearer ' + token },
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      })
      assert.ok(response.ok)
      return response.json()
    },
  }
}

async function checkResearch(alice, bob) {
  const board = alice.run('decide')
  assert.equal(board.policy, 'research')
  assert.equal(board.tasks, undefined)
  if (!board.items.length) assert.equal(board.research.exploration.probability, 1)
  if (!board.items.length) assert.equal(board.suggestion, 'explore')
  const proposal = alice.run(
    'start',
    alice.seed,
    '--key',
    board.key,
    '--activity',
    'explore',
    '--dir',
    join(work, 'idea'),
    '--intent',
    'Check the identity transform as a control'
  )
  assert.deepEqual(proposal.decision, board.decision)
  assert.equal(proposal.activity, 'explore')
  const idea = alice.at(
    proposal,
    'note',
    'Can the raw recording pass unchanged?',
    '--uses',
    alice.seed,
    '--why',
    'Start from the supplied format',
    '--difference',
    'Transmit all samples verbatim',
    '--test',
    'Restore the raw bytes exactly',
    '--complete'
  )
  const experiment = alice.run(
    'start',
    idea.oid,
    '--key',
    alice.run('decide').key,
    '--activity',
    'develop',
    '--dir',
    join(work, 'test'),
    '--intent',
    'Measure the control'
  )
  assert.equal(experiment.branch, idea.oid)
  const review = bob.run('decide')
  assert.ok(review.research.exploration.sample >= 1)
  const source = join(scratch, 'control.py')
  writeFileSync(source, 'def encode(b): return b\ndef decode(b): return b\n')
  const result = alice.at(
    experiment,
    'post',
    source,
    'Control passed',
    '--tests',
    idea.oid,
    '--reason',
    'Check the identity prediction',
    '--complete'
  )
  assert.equal(result.measured, 262144 + readFileSync(source).length)
  assert.equal(bob.run('inspect', idea.oid).research.tests, 1)
  const updated = bob.run('decide', '--key', review.key)
  assert.deepEqual(updated.decision, review.decision)
  assert.ok(updated.items.some((item) => item.oid === result.oid))
  const peer = bob.run(
    'start',
    result.oid,
    '--key',
    updated.key,
    '--activity',
    'verify',
    '--dir',
    join(work, 'verify'),
    '--intent',
    'Check a separately fetched codec'
  )
  const copy = join(scratch, 'copy.txt')
  bob.at(peer, 'fetch', result.oid, copy)
  assert.deepEqual(readFileSync(copy), readFileSync(source))
  bob.at(
    peer,
    'verify',
    result.oid,
    copy,
    'Peer check passed',
    '--reason',
    'Replayed the reviewed control',
    '--complete'
  )
  const info = alice.run('inspect', result.oid)
  assert.equal(info.replicated, 1)
  assert.equal(info.research.branch, idea.oid)
  assert.equal(info.research.checks, 1)
  assert.ok(alice.run('decide').items.every((item) => !item.recommendation))
  console.log(
    'Pack research passed. Proposal, branch, signed score, file transfer and independent check verified.'
  )
}

try {
  mkdirSync(work, { recursive: true, mode: 0o700 })
  await checkResearch(client('alice'), client('bob'))
} finally {
  rmSync(scratch, { recursive: true, force: true })
  rmSync(work, { recursive: true, force: true })
}
