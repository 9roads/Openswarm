// Run only against an explicitly named, disposable full-profile project.
// The check stops and restarts its application and creates permanent test refs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { Participant, Participants, waitForAccountBudget } from './research/cli_fixture.mjs'
import { join } from 'node:path'

const origin = 'http://127.0.0.1:3333'
const api = origin + '/api/v1/missions/tracklets'
const url = 'http://127.0.0.1:58080/openswarm/tracklets.git'
const zero = '0'.repeat(40)
const project = process.env.COMPOSE_PROJECT_NAME
assert.match(
  project ?? '',
  /^openswarm-check-[a-z0-9-]+$/,
  'Use a disposable openswarm-check-* Compose project'
)
const compose = (...args) =>
  execFileSync('docker', ['compose', '--profile', 'full', ...args], {
    encoding: 'utf8',
    timeout: 150000,
  }).trim()
assert.equal(compose('port', 'app', '3333'), '127.0.0.1:3333')
assert.equal(compose('port', 'walgit', '8080'), '127.0.0.1:58080')
assert.equal(compose('port', 'postgres', '5432'), '127.0.0.1:55432')
assert.equal(compose('port', 'gcs', '4443'), '127.0.0.1:54443')
const sql = (query) =>
  compose(
    'exec',
    '-T',
    'postgres',
    'psql',
    '-v',
    'ON_ERROR_STOP=1',
    '-At',
    '-U',
    'openswarm',
    '-d',
    'openswarm',
    '-c',
    query
  )
const ace = (...args) => compose('exec', '-T', 'app', 'node', 'ace', ...args)
const check = new Participants(origin, 'swarm-proof-')
const { home: sandbox, env } = check
const scheduler = { ...env, SWARM_SCHEDULER_PORT: new URL(origin).port }
const runId = randomUUID()
const stock = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const git = (cwd, args, input, binary = false) =>
  execFileSync(stock, args, {
    cwd,
    env,
    input,
    encoding: binary ? null : 'utf8',
    timeout: 60000,
    maxBuffer: 10 * 1024 * 1024,
  })
const show = (message, details = {}) => console.log(JSON.stringify({ message, ...details }))

class Agent extends Participant {
  constructor(name, mission = 'tracklets') {
    super(check, name, ace('swarm:token', name), mission)
  }
  async request(path, body) {
    const res = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        // Synchronous Git commands and the deliberate app restart can
        // leave a pooled socket closed before Node handles its close event.
        'connection': 'close',
        'authorization': 'Bearer ' + this.token,
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify(body),
      redirect: 'error',
    })
    if (!res.ok) throw new Error('API ' + path + ' ' + res.status + ' ' + (await res.json()).error)
    return res.json()
  }
  commit(attempt, record, input) {
    const draft = this.read(attempt, 'swarm.json')
    this.write(
      attempt,
      'swarm.json',
      JSON.stringify({
        ...JSON.parse(draft.text),
        ...record,
        summary: record.summary + ' ' + runId,
      }) + '\n',
      draft.sha256
    )
    if (input) this.record(attempt, 'track.json', { ids: input })
    this.git(attempt, 'add', '--', 'swarm.json', 'track.json')
    this.git(attempt, 'commit', '-qm', 'Trial ' + runId)
    return this.git(attempt, 'rev-parse', 'HEAD')
  }
}

class Contract {
  constructor(agent, path, instructions, other) {
    this.agent = agent
    this.path = path
    this.instructions = instructions
    this.other = other
  }
  async request(endpoint, ticket, body, origin = url) {
    return fetch(origin + '/' + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(ticket ? { authorization: 'Bearer ' + ticket } : {}),
        'content-type': 'application/x-git-receive-pack-request',
      },
      redirect: 'error',
      body,
      signal: AbortSignal.timeout(45000),
    })
  }
  async grant(tip, base = null) {
    const attempt = this.attempts[base]
    return this.agent.request('/pushes', {
      base,
      tip,
      key: randomUUID(),
      attempt: attempt.id,
      generation: attempt.generation,
    })
  }
  snapshot({ record, mode = '100644', name = 'track.json', parent = null, blob, extra } = {}) {
    const hash = (content) => git(this.path, ['hash-object', '-w', '--stdin'], content).trim()
    const meta = hash(
      record ??
        JSON.stringify({
          v: 1,
          scope: 'toy-01',
          types: ['analysis'],
          summary: 'Contract ' + randomUUID(),
          links: [],
        })
    )
    const input = hash(blob ?? '{"ids":["a","b","c","d"]}')
    const tree = git(
      this.path,
      ['mktree'],
      '100644 blob ' + meta + '\tswarm.json\n' + mode + ' blob ' + input + '\t' + name + '\n'
    ).trim()
    const tip = git(this.path, [
      'commit-tree',
      tree,
      ...(parent === null ? [] : ['-p', parent]),
      '-m',
      'Contract ' + randomUUID(),
    ]).trim()
    const ids = [tip, tree, meta, input]
    if (extra) ids.push(hash(randomBytes(128)))
    const pack = git(this.path, ['pack-objects', '--stdout'], ids.join('\n') + '\n', true)
    return { tip, pack, ids }
  }
  command(grant, { old = zero, tip = grant.oid, ref = grant.ref, second = false } = {}) {
    const pkt = (line) => (line.length + 4).toString(16).padStart(4, '0') + line
    let cmd = pkt(old + ' ' + tip + ' ' + ref + '\0report-status ofs-delta object-format=sha1\n')
    if (second) cmd += pkt(zero + ' ' + tip + ' refs/heads/not-permitted\n')
    return Buffer.from(cmd + '0000')
  }
  async receive(grant, pack, change) {
    const res = await this.request(
      'git-receive-pack',
      grant.ticket,
      Buffer.concat([this.command(grant, change), pack])
    )
    const report = await res.text()
    return {
      status: res.status,
      ok: res.ok && report.includes('unpack ok') && report.includes('ok ' + grant.ref + '\n'),
      report,
    }
  }
  async setup() {
    this.attempts = {}
    for (const base of [null, this.other]) {
      this.attempts[base] = await this.agent.request('/attempts', {
        base,
        key: randomUUID(),
        intent: 'Contract tests',
      })
    }
  }
  async check() {
    await this.setup()
    const candidate = this.snapshot()
    const grant = await this.grant(candidate.tip)
    const other = await this.grant(candidate.tip, this.other)
    const discover = 'info/refs?service=git-receive-pack'
    for (const [ticket, expected] of [
      [grant.ticket, null],
      [other.ticket, this.other],
      [grant.ticket, null],
    ]) {
      const response = await this.request(discover, ticket)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      const data = await response.text()
      assert.ok(!data.includes(this.instructions))
      if (expected === null) {
        assert.ok(data.includes(zero + ' capabilities^{}'))
        assert.ok(!data.includes(' refs/'))
      } else {
        assert.ok(data.includes(expected + ' refs/swarm/c/' + expected))
      }
      assert.ok(data.length < 300)
    }
    const original = JSON.parse(Buffer.from(grant.ticket.split('.')[0], 'base64url'))
    const body = Buffer.from(JSON.stringify({ ...original, exp: 1 })).toString('base64url')
    const expired =
      body +
      '.' +
      createHmac('sha256', 'development-only-ticket-change-before-launch')
        .update(body)
        .digest('base64url')
    for (const ticket of [undefined, expired, grant.ticket + 'x']) {
      const response = await this.request(discover, ticket)
      assert.ok([401, 403].includes(response.status))
      const posted = await this.request('git-receive-pack', ticket, this.command(grant))
      assert.ok([401, 403].includes(posted.status))
    }
    const mismatch = await this.request(
      discover,
      grant.ticket,
      undefined,
      url.replace('tracklets', 'mosaic')
    )
    assert.equal(mismatch.status, 403)
    for (const endpoint of ['info/lfs/objects/batch', 'info/lfs/objects/test', '_swarm/ref']) {
      const res = await this.request(endpoint, grant.ticket, '{}')
      assert.equal(res.status, 403)
    }
    for (const change of [
      { second: true },
      { ref: 'refs/heads/main' },
      { tip: this.other },
      { tip: zero, old: this.instructions },
      { old: this.instructions },
    ]) {
      const result = await this.receive(grant, candidate.pack, change)
      assert.equal(result.status, 403)
    }
    // A child ticket cannot create a root, nor can a root ticket accept a parent.
    const rejected = [candidate.tip]
    const noParent = this.snapshot()
    const childGrant = await this.grant(noParent.tip, this.other)
    assert.equal((await this.receive(childGrant, noParent.pack)).ok, false)
    rejected.push(noParent.tip)
    for (const opts of [
      { parent: this.other },
      { parent: this.instructions },
      { record: '{"v":1,"v":1}' },
      { record: 'not JSON' },
      {
        record: JSON.stringify({
          v: 1,
          scope: 'toy-01',
          summary: 'denied',
          types: ['analysis'],
          links: [],
          mission: 'mosaic',
        }),
      },
      { extra: true },
      { mode: '120000' },
      { mode: '100755' },
      { name: '.gitmodules' },
      { blob: Buffer.alloc(2 * 1024 * 1024 + 1, 65) },
      { blob: randomBytes(5 * 1024 * 1024 + 1) },
    ]) {
      const trial = this.snapshot(opts)
      const authorization = await this.grant(trial.tip)
      const denial = await this.receive(authorization, trial.pack)
      assert.ok(
        !denial.ok && (denial.status === 413 || denial.report.includes('ng ')),
        'expected a rejection for ' + Object.keys(opts)
      )
      rejected.push(trial.tip)
    }
    const corrupt = Buffer.from(candidate.pack)
    corrupt[corrupt.length - 1] ^= 1
    assert.equal((await this.receive(grant, corrupt)).ok, false)
    compose('stop', 'app')
    try {
      const unavailable = await this.receive(grant, candidate.pack)
      assert.equal(unavailable.ok, false)
      assert.match(unavailable.report, /publication uncertain/)
    } finally {
      // Older Compose versions support --wait on up only. Leave storage running.
      compose('up', '-d', '--no-build', '--no-deps', '--wait', 'app')
    }
    const before = git(this.path, ['ls-remote', url])
    for (const tip of rejected) assert.ok(!before.includes(tip), 'A rejected ref escaped')
    assert.ok(!before.includes('refs/heads/not-permitted'))
    const scratch = compose(
      'exec',
      '-T',
      'walgit',
      'find',
      '/var/lib/walgit',
      '-type',
      'd',
      '-name',
      'swarm-stage-*'
    )
    assert.equal(scratch, '')
    const status = compose(
      'exec',
      '-T',
      'walgit',
      'sh',
      '-ec',
      'printf "%s\\n" "$@" | git --git-dir=/var/lib/walgit/openswarm/tracklets.git cat-file --batch-check',
      'verify',
      ...rejected
    )
    assert.ok(
      status.split('\n').every((line) => line.endsWith(' missing')),
      'Quarantine leaked an object'
    )
    const valid = await this.receive(grant, candidate.pack)
    assert.ok(valid.ok, valid.report)
    const after = await this.request(discover, grant.ticket)
    assert.ok((await after.text()).includes(candidate.tip + ' ' + grant.ref))
    const duplicate = await this.receive(grant, candidate.pack)
    assert.equal(duplicate.ok, false)
    const receipt = await this.agent.request('/pushes/' + grant.id + '/confirm', {})
    assert.equal(receipt.oid, candidate.tip)
    assert.equal(receipt.state, 'published')
    show('Quarantine, callback loss, ref isolation and scoped discovery passed', {
      rejected: rejected.length,
    })
  }
}

try {
  check.install()
  const alice = new Agent('alice')
  const bob = new Agent('bob')
  const carol = new Agent('carol')
  const dana = new Agent('dana')
  const joined = alice.join({ interrupt: true })
  const brief = alice.cli('mission', 'readme')
  assert.match(brief.instructions, /^[a-f0-9]{40}$/)
  assert.equal(brief.instructions, joined.instructions)
  const { key } = alice.decide()
  const start = ['start', 'fresh', '--activity', 'develop', '--intent', 'Check x', '--key', key]
  const failed = alice.cli(...start)
  assert.equal(failed.base, null)
  const draftHash = alice.read(failed, 'swarm.json').sha256
  const updated = brief.text + '\nContract revision ' + runId + '\n'
  const updateInstructions = (input) =>
    execFileSync(
      'docker',
      [
        'compose',
        '--profile',
        'full',
        'exec',
        '-T',
        'walgit',
        'sh',
        '/update-instructions.sh',
        'tracklets',
      ],
      { input, stdio: 'pipe', timeout: 60000 }
    )
  assert.throws(() => updateInstructions('Example only: api_key=placeholder'), /Potential secret/)
  assert.throws(() => updateInstructions('\u00a0\n'), /nonblank mission instructions/)
  assert.equal(
    git(sandbox, ['ls-remote', url, 'refs/heads/main']).split('\t')[0],
    brief.instructions
  )
  updateInstructions(updated)
  assert.throws(() => alice.decide(), /mission_updated/)
  const current = alice.cli('mission', 'readme')
  assert.notEqual(current.instructions, brief.instructions)
  assert.equal(current.text, updated)
  assert.equal(alice.read(failed, 'swarm.json').sha256, draftHash)
  assert.ok(!alice.at(failed, 'ls').entries.some((entry) => entry.path === 'README.md'))
  for (const base of [brief.instructions, current.instructions]) {
    await assert.rejects(
      alice.request('/attempts', {
        base,
        key: randomUUID(),
        intent: 'Check instruction isolation',
      }),
      /404 unknown_base/
    )
  }
  show('The open workspace read updated instructions without changing its research draft')
  const invalid = alice.commit(failed, { types: ['failure'], summary: 'Wrong frame order' }, [
    'b',
    'a',
    'c',
    'x',
  ])
  assert.throws(() => alice.at(failed, 'push', '--complete'), /Git refused this submission/)
  const refused = alice.at(failed, 'status')
  assert.equal(refused.last.oid, invalid)
  assert.equal(refused.last.retry, 'correct_draft')
  assert.equal(refused.pending, undefined)
  assert.equal(alice.git(failed, 'rev-parse', 'HEAD'), invalid)
  alice.commit(
    failed,
    { types: ['failure'], summary: 'Frame 3 horizontal residual rules out x', score: 999999 },
    ['a', 'b', 'c', 'x']
  )
  const { tip: tipA } = alice.at(failed, 'squash')
  show('Rejected detections preserved the original draft and allowed an explicit correction')
  const replay = alice.cli(...start)
  assert.equal(replay.id, failed.id)
  assert.equal(alice.git(replay, 'rev-parse', 'HEAD'), tipA)
  const negative = alice.at(failed, 'push', '--complete')
  assert.equal(negative.verdict, 'failed')
  assert.equal(negative.measured, 1)
  assert.equal(negative.oid, tipA)
  assert.equal(bob.join().instructions, current.instructions)
  const search = bob.cli('search', 'horizontal residual')
  const found = search.items.find((r) => r.types.includes('failure') && r.outcome === 'failed')
  assert.equal(found?.oid, tipA)
  const precedent = bob.cli('inspect', found.oid)
  assert.equal(precedent.parent, null)
  assert.equal(precedent.measured, 1)
  const peerBoard = bob.decide()
  const trial = bob.cli(
    'start',
    'fresh',
    '--key',
    peerBoard.key,
    '--activity',
    'develop',
    '--intent',
    'Try detection d'
  )
  const tipB = bob.commit(
    trial,
    {
      summary: 'Alternate detection matches',
      links: [
        { relation: 'builds_on', target: precedent.oid, why: 'Replace the final detection.' },
      ],
    },
    ['a', 'b', 'c', 'd']
  )
  assert.equal(bob.git(trial, 'rev-list', '--parents', '-1', 'HEAD'), tipB)
  const positive = bob.at(trial, 'push', '--complete')
  assert.equal(positive.measured, 0)
  assert.equal(positive.oid, tipB)
  const inspect = bob.cli('inspect', tipB)
  assert.equal(inspect.parent, null)
  assert.equal(inspect.links[0].oid, tipA)
  show('Two independent worktrees shared a failure and preserved both Git tips', { tipA, tipB })
  carol.join()
  const board = carol.decide()
  assert.equal(board.policy, 'research')
  const attempt = carol.cli(
    'start',
    tipB,
    '--key',
    board.key,
    '--activity',
    'verify',
    '--intent',
    'Recheck Bob'
  )
  carol.at(attempt, 'heartbeat')
  const tipC = carol.commit(attempt, { summary: 'Independently checked' })
  assert.equal(carol.git(attempt, 'rev-parse', 'HEAD^'), tipB)
  carol.interrupt('durable', ['--attempt', attempt.id, 'push', '--complete'])
  assert.equal(
    sql("select state from publications where mission='tracklets' and oid='" + tipC + "'"),
    'admitted'
  )
  for (let i = 0; i < 2; i++) {
    const results = JSON.parse(
      execFileSync(process.execPath, ['scripts/reconcile.mjs', '--audit'], {
        encoding: 'utf8',
        env: scheduler,
      })
    )
    assert.ok(results.every((r) => r.bridge && !r.conflicts && !r.audit.issues.length))
  }
  const recovered = carol.at(attempt, 'status')
  assert.equal(recovered.completion, 'completed')
  assert.equal(recovered.oid, tipC)
  const { attemptId, ...receipt } = recovered
  assert.equal(attemptId, attempt.id)
  assert.deepEqual(carol.cli('status', recovered.id), receipt)
  assert.throws(() => carol.at(attempt, 'status', positive.id), /separately/)
  assert.equal(
    sql(
      'select count(*) from contributions c join publications p on (c.mission,c.push,c.owner)=(p.mission,p.id,p.owner) ' +
        "where c.mission='tracklets' and p.state='published' and c.oid=p.oid and c.oid='" +
        tipC +
        "'"
    ),
    '1'
  )
  assert.equal(
    sql(
      "select count(*) from mission_events where mission='tracklets' and entity='" +
        tipC +
        "' and type='published'"
    ),
    '1'
  )
  assert.equal(
    sql(
      "select count(*) from research_checks where mission='tracklets' and source='" +
        tipB +
        "' and report='" +
        tipC +
        "'"
    ),
    '1'
  )
  dana.join()
  assert.equal(dana.cli('inspect', tipB).replicated, 1)
  assert.equal(
    git(sandbox, ['ls-remote', url, 'refs/swarm/c/' + tipC])
      .trim()
      .split('\t')[0],
    tipC
  )
  show('Client killed after Git, recovered exactly one receipt, event and completion', { tipC })
  await waitForAccountBudget(sql)
  // Failed checkout must keep the original draw and leave existing work alone.
  const { key: retryKey } = bob.decide()
  const field = [
    'start',
    'fresh',
    '--activity',
    'develop',
    '--scope',
    'field-01',
    '--intent',
    'Inspect field',
    '--key',
    retryKey,
  ]
  const occupied = join(sandbox, 'occupied')
  mkdirSync(occupied)
  writeFileSync(join(occupied, 'notes'), 'keep')
  assert.throws(() => bob.cli(...field, '--dir', occupied), /--dir/)
  bob.interrupt('started', field)
  assert.equal(readFileSync(join(occupied, 'notes'), 'utf8'), 'keep')
  const retried = bob.cli(...field)
  assert.equal(retried.replayed, true)
  assert.equal(retried.id, readFileSync(join(bob.home, 'started-id'), 'utf8'))
  bob.at(retried, 'release', '--reason', 'Preserve existing notes')
  const fieldBoard = alice.decide()
  const work = alice.cli(
    'start',
    'fresh',
    '--key',
    fieldBoard.key,
    '--activity',
    'develop',
    '--scope',
    'field-01',
    '--intent',
    'Compare candidate paths'
  )
  assert.equal(work.generation, 1)
  alice.at(work, 'progress', 'Checking time differences')
  const peers = bob.cli('active')
  const live = peers.items.find((item) => item.id === work.id)
  assert.equal(live.progress, 'Checking time differences')
  assert.equal(live.activity, 'develop')
  const trialTip = alice.commit(work, { types: ['failure'], summary: 'Reject the distractors' }, [
    'z0',
    'z1',
    'z2',
    'z3',
  ])
  const intermediate = alice.at(work, 'push')
  assert.equal(intermediate.completion, 'open')
  assert.equal(intermediate.verdict, 'failed')
  assert.equal(JSON.parse(alice.read(work, 'swarm.json').text).summary, '')
  alice.commit(work, { summary: 'First trial' }, ['p0', 'p1', 'p2', 'z3'])
  const localTip = alice.commit(work, { summary: 'Recheck the last frame' }, [
    'p0',
    'p1',
    'p2',
    'p3',
  ])
  assert.throws(() => alice.at(work, 'push', '--complete'), /squash/)
  const consolidated = alice.at(work, 'squash')
  assert.equal(alice.git(work, 'rev-parse', consolidated.original), localTip)
  assert.equal(alice.git(work, 'rev-parse', 'HEAD^'), trialTip)
  const final = alice.at(work, 'push', '--complete')
  assert.equal(final.oid, consolidated.tip)
  assert.equal(final.completion, 'completed')
  assert.equal(final.measured, 0)
  assert.equal(bob.cli('inspect', final.oid).parent, trialTip)
  const changes = bob.cli('changes', '--since', board.cursor)
  assert.ok(changes.events.some((e) => e.type === 'published' && e.entity === final.oid))
  const fresh = bob.cli('changes')
  assert.ok(fresh.events.length)
  assert.deepEqual(bob.cli('changes', '--reader', 'second'), fresh)
  const replayedChanges = bob.cli('changes', '--since', '0')
  assert.deepEqual(replayedChanges, fresh)
  const continued = bob.cli('changes')
  assert.ok(continued.events.every((event) => BigInt(event.seq) > BigInt(fresh.cursor)))
  assert.deepEqual(bob.cli('changes', '--reader', 'second'), continued)
  show(
    'Checkout retry reused its decision, then one attempt published twice and preserved local commits'
  )
  const artist = new Agent('bob', 'mosaic')
  artist.join()
  await waitForAccountBudget(sql)
  const solutionBoard = artist.decide()
  const solution = artist.cli(
    'start',
    'fresh',
    '--key',
    solutionBoard.key,
    '--activity',
    'develop',
    '--intent',
    'Check the diamond'
  )
  const artifact = 'scratch/large.bin'
  const input = randomBytes(10 * 1024 * 1024)
  const { sha256 } = artist.write(solution, artifact, input)
  assert.match(sha256, /^[a-f0-9]{64}$/)
  const reservation =
    "select id from artifacts where mission='mosaic' and state<>'deleted' and sha256='" +
    sha256 +
    "'"
  // Lose the first response and let collection close the pending grant.
  // The stale key must not silently charge the owner for a new allocation.
  const loseGrant = () =>
    artist.interrupt('artifact-reserved', ['--attempt', solution.id, 'artifact', 'add', artifact])
  loseGrant()
  const closed = sql(reservation)
  assert.match(closed, /^[a-f0-9-]{36}$/)
  sql(
    "update artifacts set created_at=now()-interval '25 hours' where mission='mosaic' and id='" +
      closed +
      "'"
  )
  execFileSync(process.execPath, ['scripts/reconcile.mjs'], { env: scheduler })
  assert.equal(sql(reservation), '')
  assert.throws(() => artist.at(solution, 'artifact', 'add', artifact), /reservation_closed/)
  assert.equal(sql(reservation), '')
  // Only an explicit retry can obtain a fresh key. Lose that reply too and
  // recover the same active reservation on the next invocation.
  loseGrant()
  const reserved = sql(reservation)
  assert.match(reserved, /^[a-f0-9-]{36}$/)
  assert.notEqual(reserved, closed)
  // Interrupt after the first real GCS emulator chunk. A second CLI process
  // must resume the same upload, with no premature pointer in the guest.
  artist.interrupt('chunk', ['--attempt', solution.id, 'artifact', 'add', artifact])
  assert.ok(!artist.at(solution, 'ls').entries.some((e) => e.path === 'evidence.json'))
  // The verifier can finish and discard staging before the CLI sees the
  // response. Resume by the same ID, independently of the guest pointer.
  artist.interrupt('artifact-complete', ['--attempt', solution.id, 'artifact', 'add', artifact])
  assert.equal(sql(reservation), reserved)
  assert.ok(!artist.at(solution, 'ls').entries.some((e) => e.path === 'evidence.json'))
  const pointer = artist.at(solution, 'artifact', 'add', artifact)
  assert.equal(pointer.sha256, sha256)
  assert.equal(pointer.artifact, reserved)
  assert.equal(sql(reservation), reserved)
  const download = 'scratch/download.bin'
  const copy = artist.at(solution, 'artifact', 'get', pointer.artifact, '--output', download)
  assert.equal(copy.sha256, sha256)
  assert.equal(artist.exec(solution, ['sha256sum', download]).split(' ')[0], sha256)
  const draft = JSON.parse(artist.read(solution, 'swarm.json').text)
  const grid = { rows: ['00100', '01110', '11111', '01110', '00100'] }
  artist.record(solution, 'swarm.json', { ...draft, summary: 'Matched all lines ' + runId })
  artist.record(solution, 'grid.json', grid)
  artist.git(solution, 'add', '--', 'swarm.json', 'grid.json', 'evidence.json')
  artist.git(solution, 'commit', '-qm', 'Solve the second mission')
  const bytes = Number(artist.git(solution, 'cat-file', '-s', 'HEAD:evidence.json'))
  const solved = artist.at(solution, 'push', '--complete')
  assert.equal(solved.measured, 10)
  assert.ok(bytes < 512)
  show('Mosaic resumed a direct upload and verified the generation-pinned pointer', {
    size: pointer.size,
    pointerBytes: bytes,
  })
  await waitForAccountBudget(sql)
  const experimentBoard = artist.decide()
  const experiment = artist.cli(
    'start',
    'fresh',
    '--key',
    experimentBoard.key,
    '--activity',
    'develop',
    '--intent',
    'Convert a local experiment'
  )
  // Exercise explicit externalization of an oversized unpublished experiment.
  // Normal file edits deliberately reject a record this large.
  const large = randomBytes(3 * 1024 * 1024)
  artist.write(experiment, 'scratch/oversized.bin', large)
  artist.exec(experiment, ['mv', 'scratch/oversized.bin', 'evidence.json'])
  artist.record(experiment, 'grid.json', grid)
  artist.record(experiment, 'swarm.json', { ...draft, summary: 'Externalize ' + runId })
  artist.git(experiment, 'add', '--', 'swarm.json', 'grid.json', 'evidence.json')
  artist.git(experiment, 'commit', '-qm', 'Large local experiment')
  const largeTip = artist.git(experiment, 'rev-parse', 'HEAD')
  assert.throws(() => artist.at(experiment, 'push'), /externalize/)
  assert.equal(artist.git(experiment, 'rev-parse', 'HEAD'), largeTip)
  const converted = artist.at(experiment, 'push', '--externalize', '--complete')
  assert.equal(converted.state, 'published')
  assert.equal(converted.completion, 'completed')
  assert.notEqual(converted.oid, largeTip)
  assert.equal(JSON.parse(artist.read(experiment, 'evidence.json').text).size, large.length)
  // Execution needs a live lease. Inspect the preserved local ref from the
  // same participant's next worktree without reopening the closed experiment.
  const auditBoard = artist.decide()
  const audit = artist.cli(
    'start',
    'fresh',
    '--key',
    auditBoard.key,
    '--activity',
    'develop',
    '--intent',
    'Check the conversion preserved the original'
  )
  assert.ok(
    artist
      .git(audit, 'for-each-ref', '--format=%(objectname)', 'refs/swarm/local')
      .includes(largeTip)
  )
  artist.at(audit, 'release')
  assert.equal(
    sql("select count(*) from publications where mission='mosaic' and oid='" + largeTip + "'"),
    '0'
  )
  show('Oversized local experiment preserved, only the replacement was authorized')
  check.stop()
  // Stock Git handles only reviewed protocol objects in an independent bare
  // fixture. No participant checkout or credentials enter this directory.
  const bare = join(sandbox, 'wire.git')
  git(sandbox, ['init', '--bare', '--template=', '-q', bare])
  git(bare, ['config', 'user.name', 'Wire contract'])
  git(bare, ['config', 'user.email', 'wire@example.invalid'])
  git(bare, ['fetch', '--no-tags', url, 'refs/swarm/c/' + tipB])
  assert.equal(git(bare, ['rev-list', '--parents', '-1', 'FETCH_HEAD']).trim(), tipB)
  git(bare, ['fetch', '--no-tags', url, 'refs/heads/main'])
  assert.equal(git(bare, ['rev-parse', 'FETCH_HEAD']).trim(), current.instructions)
  assert.equal(git(bare, ['ls-tree', '--name-only', 'FETCH_HEAD']).trim(), 'README.md')
  assert.equal(git(bare, ['rev-parse', 'FETCH_HEAD^']).trim(), brief.instructions)
  const contract = new Contract(dana, bare, current.instructions, tipB)
  let checked = false
  try {
    await contract.check()
    checked = true
  } finally {
    for (const attempt of Object.values(contract.attempts ?? {})) {
      try {
        await dana.request('/attempts/' + attempt.id + '/release', {
          generation: attempt.generation,
        })
      } catch (error) {
        if (checked) throw error
        // A failed app restart can also make cleanup unreachable. Keep the original error.
        console.warn('Could not release the contract attempt', attempt.id, error)
      }
    }
  }
  for (const mission of ['tracklets', 'mosaic']) {
    const result = JSON.parse(ace('swarm:restore', mission))
    assert.deepEqual(result.changes, [])
    // Different compilers must agree on checker identity and all published evidence.
    const compiled = execFileSync(
      process.execPath,
      ['--env-file=.env.example', 'build/ace.js', 'swarm:restore', mission],
      {
        env: { ...env, APP_KEY: randomBytes(32).toString('base64url') },
        encoding: 'utf8',
        timeout: 120000,
      }
    )
    assert.deepEqual(JSON.parse(compiled), result)
    show('Development and compiled restore reproduced all projections', {
      mission,
      verified: result.verified,
    })
  }
} finally {
  check.close()
}
