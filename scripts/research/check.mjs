// Disposable integration check. No agent, optimization, or unseen measurement.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { Participant, Participants } from './cli_fixture.mjs'

assert.deepEqual(process.argv.slice(2), ['--vm'], 'Pack trials require a native VM')
const { COMPOSE_PROJECT_NAME, PACK_EVALUATOR, PACK_RUN_ID, PACK_SIGNING_FILE, PACK_DATA_FILE } =
  process.env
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
const check = new Participants(api, 'pack-check-')
const lab = join(import.meta.dirname, 'lab.mjs')

class Worker extends Participant {
  constructor(name) {
    super(check, name, compose('exec', '-T', 'app', 'node', 'ace', 'swarm:token', name), 'pack')
    // Lab and the built-in evaluator use the installed path under each participant's HOME.
    const bin = join(this.home, '.local/bin')
    mkdirSync(bin, { recursive: true, mode: 0o700 })
    symlinkSync(check.binary, join(bin, 'openswarm'))
    this.join()
  }

  run(...args) {
    if (['start', 'resume', '--attempt'].includes(args[0])) check.select(this)
    const child = spawnSync(process.execPath, [lab, ...args], {
      cwd: this.home,
      env: {
        ...this.env,
        LAB_READER: this.name,
        PACK_EVALUATOR,
        PACK_RUN_ID,
        PACK_SIGNING_FILE,
        PACK_DATA_FILE,
      },
      encoding: 'utf8',
      timeout: 600000,
    })
    if (child.status !== 0)
      throw new Error(this.name + ' ' + args[0] + ' failed. ' + child.stderr.slice(-500))
    return JSON.parse(child.stdout)
  }

  trial(attempt, ...args) {
    return this.run('--attempt', attempt.id, ...args)
  }
}

function checkResearch(alice) {
  const board = alice.run('decide')
  assert.equal(board.policy, 'research')
  if (!board.items.length) assert.equal(board.research.exploration.probability, 1)
  if (!board.items.length) assert.equal(board.suggestion, 'explore')
  const proposal = alice.run(
    'start',
    'fresh',
    '--key',
    board.key,
    '--activity',
    'explore',
    '--intent',
    'Check the identity transform as a control'
  )
  assert.deepEqual(proposal.decision, board.decision)
  assert.equal(proposal.activity, 'explore')
  assert.equal(proposal.base, null)
  const idea = alice.trial(
    proposal,
    'note',
    'Can the raw recording pass unchanged?',
    '--difference',
    'Transmit all samples verbatim',
    '--test',
    'Restore the raw bytes exactly',
    '--complete'
  )
  const next = alice.run('decide')
  assert.ok(next.suggestion && next.items.some((item) => item.oid === idea.oid))
  const gaps = alice.run('gaps', '--untested', '--scope', 'sensors')
  assert.ok(gaps.items.some((item) => item.oid === idea.oid))
  const experiment = alice.run(
    'start',
    idea.oid,
    '--key',
    next.key,
    '--activity',
    'develop',
    '--intent',
    'Measure the control'
  )
  assert.equal(experiment.branch, idea.oid)
  const bob = new Worker('bob')
  const review = bob.run('decide')
  assert.equal(review.research.exploration.probability, next.research.exploration.probability)
  const source = 'scratch/control.py'
  const code = `import os
def encode(data):
    assert os.geteuid() == 1000
    assert os.path.samefile(os.getcwd(), os.environ["HOME"])
    assert "PACK_SIGNING_FILE" not in os.environ and "PACK_DATA_FILE" not in os.environ
    assert "SWARM_TOKEN" not in os.environ
    open("scratch", "x").close()
    return data
decode = encode
`
  alice.write(experiment, source, code)
  const result = alice.trial(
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
  assert.equal(result.measured, 262144 + Buffer.byteLength(code))
  assert.equal(bob.run('inspect', idea.oid).research.tests, 1)
  const graph = bob.run('graph', idea.oid, '--direction', 'descendants', '--relation', 'tests')
  assert.ok(graph.edges.some((link) => link.dependent === result.oid))
  assert.equal(bob.run('branch', result.oid).branch, idea.oid)
  const comparison = bob.run('compare', result.oid, idea.oid)
  assert.deepEqual(comparison.items.map((item) => item.oid), [result.oid, idea.oid])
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
    '--intent',
    'Check a separately fetched codec'
  )
  const copy = 'scratch/copy.txt'
  bob.trial(peer, 'fetch', result.oid, copy)
  assert.equal(bob.read(peer, copy).text, code)
  bob.trial(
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
  check.install()
  checkResearch(new Worker('alice'))
} finally {
  check.close()
}
