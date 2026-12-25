// Run only against an explicitly named, disposable full-profile project.
// The check stops and restarts its application and creates permanent test refs.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const api = 'http://127.0.0.1:3333/api/v1/missions/tracklets'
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
const sandbox = mkdtempSync(join(tmpdir(), 'swarm-proof-'))
const bin = join(sandbox, 'bin')
const runId = randomUUID()
const stock = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const env = {
  HOME: sandbox,
  PATH: bin + ':' + process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
}
const git = (cwd, args, input, binary = false) =>
  execFileSync(stock, args, {
    cwd,
    env,
    input,
    encoding: binary ? null : 'utf8',
    timeout: 60000,
    maxBuffer: 10 * 1024 * 1024,
  })
const json = (path, value) => writeFileSync(path, JSON.stringify(value) + '\n')
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const show = (message, details = {}) => console.log(JSON.stringify({ message, ...details }))

class Agent {
  constructor(name) {
    this.name = name
    this.token = ace('swarm:token', name)
    assert.ok(this.token.startsWith('oat_'), 'Expected an isolated development token')
  }
  cli(cwd, ...args) {
    const result = spawnSync(stock, ['swarm', ...args, '--json'], {
      cwd,
      encoding: 'utf8',
      env: { ...env, SWARM_TOKEN: this.token },
      timeout: 150000,
    })
    if (result.status !== 0) throw new Error(this.name + ' ' + args[0] + ' ' + result.stderr)
    return JSON.parse(result.stdout)
  }
  join(mission = 'tracklets') {
    return this.cli(sandbox, 'join', mission, '--dir', this.name + '-' + mission)
  }
  async request(path, body) {
    const res = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers: {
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
  commit(path, record, input) {
    const file = join(path, 'swarm.json')
    json(file, { ...read(file), ...record, summary: record.summary + ' ' + runId })
    if (input) json(join(path, 'track.json'), { ids: input })
    git(path, ['add', '--', 'swarm.json', 'track.json'])
    git(path, ['commit', '-qm', 'Trial ' + runId])
    return git(path, ['rev-parse', 'HEAD']).trim()
  }
  async interrupt(path) {
    // Git writes a marker only after stock git-push reports durable success.
    // Terminate the calling CLI before it can request SQL confirmation.
    const wrapper = join(bin, 'git')
    assert.match(stock, /^\/[a-zA-Z0-9_./-]+$/)
    writeFileSync(
      wrapper,
      '#!/bin/sh\n' +
        stock +
        ' "$@" || exit $?\nif [ "$1" = push ]; then touch "$HOME/durable"; kill -KILL "$PPID"; fi\n',
      { mode: 0o700 }
    )
    try {
      const result = spawnSync(join(bin, 'git-swarm'), ['push', '--complete', '--json'], {
        cwd: path,
        env: { ...env, SWARM_TOKEN: this.token },
        timeout: 90000,
      })
      assert.notEqual(result.status, 0)
      assert.ok(
        existsSync(join(sandbox, 'durable')),
        'No durable Git acknowledgement before interruption'
      )
    } finally {
      rmSync(wrapper)
    }
  }
}

class Contract {
  constructor(agent, path, seed, other) {
    this.agent = agent
    this.path = path
    this.seed = seed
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
  async grant(tip, base = this.seed) {
    const attempt = this.attempts[base]
    return this.agent.request('/pushes', {
      base,
      tip,
      key: randomUUID(),
      attempt: attempt.id,
      generation: attempt.generation,
    })
  }
  snapshot({ record, mode = '100644', name = 'track.json', parent = this.seed, blob, extra } = {}) {
    const hash = (content) => git(this.path, ['hash-object', '-w', '--stdin'], content).trim()
    const meta = hash(
      record ??
        JSON.stringify({
          v: 1,
          scope: 'toy-01',
          kind: 'result',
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
      '-p',
      parent,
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
    for (const base of [this.seed, this.other]) {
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
    for (const [ticket, expected, hidden] of [
      [grant.ticket, this.seed, this.other],
      [other.ticket, this.other, this.seed],
      [grant.ticket, this.seed, this.other],
    ]) {
      const response = await this.request(discover, ticket)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      const data = await response.text()
      assert.ok(data.includes(expected + ' refs/'))
      assert.ok(!data.includes(hidden))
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
      { tip: zero, old: this.seed },
      { old: this.seed },
    ]) {
      const result = await this.receive(grant, candidate.pack, change)
      assert.equal(result.status, 403)
    }
    const rejected = [candidate.tip]
    for (const opts of [
      { parent: this.other },
      { record: '{"v":1,"v":1}' },
      { record: 'not JSON' },
      {
        record: JSON.stringify({
          v: 1,
          scope: 'toy-01',
          summary: 'denied',
          kind: 'result',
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
  assert.ok(existsSync('build/cli/git_swarm.js'), 'Run npm run build first')
  mkdirSync(bin)
  execFileSync('sh', ['scripts/install-cli.sh'], { env: { ...env, PREFIX: sandbox } })
  const alice = new Agent('alice')
  const bob = new Agent('bob')
  const carol = new Agent('carol')
  const dana = new Agent('dana')
  const root = alice.join()
  const key = alice.cli(root.path, 'decide').key
  const start = ['start', root.seed, '--activity', 'develop', '--intent', 'Check x', '--key', key]
  const failed = alice.cli(root.path, ...start)
  const tipA = alice.commit(
    failed.path,
    { kind: 'failure', summary: 'Frame 3 horizontal residual rules out x', score: 999999 },
    ['a', 'b', 'c', 'x']
  )
  const replay = alice.cli(root.path, ...start)
  assert.equal(replay.id, failed.id)
  assert.equal(git(replay.path, ['rev-parse', 'HEAD']).trim(), tipA)
  const negative = alice.cli(failed.path, 'push', '--complete')
  assert.equal(negative.verdict, 'failed')
  assert.equal(negative.measured, 1)
  assert.equal(negative.oid, tipA)
  const peer = bob.join()
  const search = bob.cli(peer.path, 'search', 'horizontal residual')
  const found = search.items.find((r) => r.kind === 'failure' && r.outcome === 'failed')
  assert.equal(found?.oid, tipA)
  const precedent = bob.cli(peer.path, 'inspect', found.oid)
  assert.equal(precedent.parent, peer.seed)
  assert.equal(precedent.measured, 1)
  const trial = bob.cli(
    peer.path,
    'start',
    peer.seed,
    '--key',
    bob.cli(peer.path, 'decide').key,
    '--activity',
    'develop',
    '--intent',
    'Try detection d'
  )
  const tipB = bob.commit(
    trial.path,
    {
      summary: 'Alternate detection matches',
      links: [
        { relation: 'builds_on', target: precedent.oid, why: 'Replace the final detection.' },
      ],
    },
    ['a', 'b', 'c', 'd']
  )
  assert.equal(git(trial.path, ['rev-parse', 'HEAD^']).trim(), root.seed)
  const positive = bob.cli(trial.path, 'push', '--complete')
  assert.equal(positive.measured, 0)
  assert.equal(positive.oid, tipB)
  const inspect = bob.cli(peer.path, 'inspect', tipB)
  assert.equal(inspect.parent, root.seed)
  assert.equal(inspect.links[0].oid, tipA)
  show('Two independent worktrees shared a failure and preserved both Git tips', { tipA, tipB })
  const checker = carol.join()
  const board = carol.cli(checker.path, 'decide')
  assert.equal(board.policy, 'research')
  assert.equal(board.tasks, undefined)
  const attempt = carol.cli(
    checker.path,
    'start',
    tipB,
    '--key',
    board.key,
    '--activity',
    'verify',
    '--intent',
    'Recheck Bob'
  )
  carol.cli(attempt.path, 'heartbeat')
  const tipC = carol.commit(attempt.path, { summary: 'Independently checked' })
  await carol.interrupt(attempt.path)
  assert.equal(
    sql("select state from publications where mission='tracklets' and oid='" + tipC + "'"),
    'admitted'
  )
  for (let i = 0; i < 2; i++) {
    const results = JSON.parse(
      execFileSync(process.execPath, ['scripts/reconcile.mjs', '--audit'], {
        encoding: 'utf8',
        env,
      })
    )
    assert.ok(results.every((r) => r.bridge && !r.conflicts && !r.audit.issues.length))
  }
  const recovered = carol.cli(attempt.path, 'status')
  assert.equal(recovered.completion, 'completed')
  assert.equal(recovered.oid, tipC)
  assert.deepEqual(carol.cli(attempt.path, 'status', recovered.id), recovered)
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
  const fourth = dana.join()
  assert.equal(dana.cli(fourth.path, 'inspect', tipB).replicated, 1)
  assert.equal(
    git(checker.path, ['ls-remote', url, 'refs/swarm/c/' + tipC])
      .trim()
      .split('\t')[0],
    tipC
  )
  show('Client killed after Git, recovered exactly one receipt, event and completion', { tipC })
  // Failed checkout must keep the original draw and leave existing work alone.
  const retryKey = bob.cli(peer.path, 'decide').key
  const field = [
    'start',
    peer.seed,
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
  assert.throws(() => bob.cli(peer.path, ...field, '--dir', occupied), /already exists/)
  assert.equal(readFileSync(join(occupied, 'notes'), 'utf8'), 'keep')
  const retried = bob.cli(peer.path, ...field)
  assert.equal(retried.replayed, true)
  bob.cli(retried.path, 'release', '--reason', 'Preserve existing notes')
  const work = alice.cli(
    root.path,
    'start',
    root.seed,
    '--key',
    alice.cli(root.path, 'decide').key,
    '--activity',
    'develop',
    '--scope',
    'field-01',
    '--intent',
    'Compare candidate paths'
  )
  assert.equal(work.generation, 1)
  alice.cli(work.path, 'progress', 'Checking time differences')
  const peers = bob.cli(peer.path, 'active')
  const live = peers.items.find((item) => item.id === work.id)
  assert.equal(live.progress, 'Checking time differences')
  assert.equal(live.activity, 'develop')
  const trialTip = alice.commit(work.path, { kind: 'failure', summary: 'Reject the distractors' }, [
    'z0',
    'z1',
    'z2',
    'z3',
  ])
  const intermediate = alice.cli(work.path, 'push')
  assert.equal(intermediate.completion, 'open')
  assert.equal(intermediate.verdict, 'failed')
  assert.equal(read(join(work.path, 'swarm.json')).summary, '')
  alice.commit(work.path, { summary: 'First trial' }, ['p0', 'p1', 'p2', 'z3'])
  const localTip = alice.commit(work.path, { summary: 'Recheck the last frame' }, [
    'p0',
    'p1',
    'p2',
    'p3',
  ])
  assert.throws(() => alice.cli(work.path, 'push', '--complete'), /squash/)
  const consolidated = alice.cli(work.path, 'squash')
  assert.equal(git(work.path, ['rev-parse', consolidated.original]).trim(), localTip)
  assert.equal(git(work.path, ['rev-parse', 'HEAD^']).trim(), trialTip)
  const final = alice.cli(work.path, 'push', '--complete')
  assert.equal(final.oid, consolidated.tip)
  assert.equal(final.completion, 'completed')
  assert.equal(final.measured, 0)
  assert.equal(bob.cli(peer.path, 'inspect', final.oid).parent, trialTip)
  const changes = bob.cli(peer.path, 'changes', '--since', board.cursor)
  assert.ok(changes.events.some((e) => e.type === 'published' && e.entity === final.oid))
  const fresh = bob.cli(peer.path, 'changes')
  assert.ok(fresh.events.length)
  assert.deepEqual(bob.cli(peer.path, 'changes', '--reader', 'second'), fresh)
  const replayedChanges = bob.cli(peer.path, 'changes', '--since', '0')
  assert.deepEqual(replayedChanges, fresh)
  const continued = bob.cli(peer.path, 'changes')
  assert.ok(continued.events.every((event) => BigInt(event.seq) > BigInt(fresh.cursor)))
  assert.deepEqual(bob.cli(peer.path, 'changes', '--reader', 'second'), continued)
  show(
    'Checkout retry reused its decision, then one attempt published twice and preserved local commits'
  )
  const mosaic = bob.join('mosaic')
  const solution = bob.cli(
    mosaic.path,
    'start',
    mosaic.seed,
    '--key',
    bob.cli(mosaic.path, 'decide').key,
    '--activity',
    'develop',
    '--intent',
    'Check the diamond'
  )
  const artifact = join(sandbox, 'large.bin')
  writeFileSync(artifact, randomBytes(10 * 1024 * 1024))
  // Inject a single interruption into this CLI process after one real GCS
  // emulator chunk. A second process must resume at the acknowledged offset.
  const stop = join(sandbox, 'stop-upload.mjs')
  writeFileSync(
    stop,
    `const send = globalThis.fetch
    globalThis.fetch = (url, init) => {
      if (init?.method === 'PUT' && init.headers['Content-Range'].startsWith('bytes 8388608-'))
        throw new Error('test interruption after first chunk')
      return send(url, init)
    }`
  )
  const paused = spawnSync(
    process.execPath,
    ['--import', stop, join(bin, 'git-swarm'), 'artifact', 'add', artifact],
    {
      cwd: solution.path,
      encoding: 'utf8',
      env: { ...env, SWARM_TOKEN: bob.token },
      timeout: 60000,
    }
  )
  assert.equal(paused.status, 1)
  assert.match(paused.stderr, /test interruption after first chunk/)
  assert.ok(!existsSync(join(solution.path, 'evidence.json')))
  const pointer = bob.cli(solution.path, 'artifact', 'add', artifact)
  const download = join(sandbox, 'download.bin')
  bob.cli(solution.path, 'artifact', 'get', pointer.artifact, '--output', download)
  assert.ok(readFileSync(artifact).equals(readFileSync(download)))
  const draft = join(solution.path, 'swarm.json')
  json(draft, { ...read(draft), summary: 'Matched all lines ' + runId })
  json(join(solution.path, 'grid.json'), { rows: ['00100', '01110', '11111', '01110', '00100'] })
  git(solution.path, ['add', '--', 'swarm.json', 'grid.json', 'evidence.json'])
  git(solution.path, ['commit', '-qm', 'Solve the second mission'])
  const solved = bob.cli(solution.path, 'push', '--complete')
  assert.equal(solved.measured, 10)
  const bytes = Number(git(solution.path, ['cat-file', '-s', 'HEAD:evidence.json']))
  assert.ok(bytes < 512)
  show('Mosaic resumed a direct upload and verified the generation-pinned pointer', {
    size: pointer.size,
    pointerBytes: bytes,
  })
  const experiment = bob.cli(
    mosaic.path,
    'start',
    mosaic.seed,
    '--key',
    bob.cli(mosaic.path, 'decide').key,
    '--activity',
    'develop',
    '--intent',
    'Convert a local experiment'
  )
  const original = join(experiment.path, 'evidence.json')
  writeFileSync(original, randomBytes(3 * 1024 * 1024))
  json(join(experiment.path, 'grid.json'), { rows: ['00100', '01110', '11111', '01110', '00100'] })
  json(join(experiment.path, 'swarm.json'), { ...read(draft), summary: 'Externalize ' + runId })
  git(experiment.path, ['add', '--', 'swarm.json', 'grid.json', 'evidence.json'])
  git(experiment.path, ['commit', '-qm', 'Large local experiment'])
  const largeTip = git(experiment.path, ['rev-parse', 'HEAD']).trim()
  assert.throws(() => bob.cli(experiment.path, 'push'), /externalize/)
  assert.equal(git(experiment.path, ['rev-parse', 'HEAD']).trim(), largeTip)
  const converted = bob.cli(experiment.path, 'push', '--externalize', '--complete')
  assert.equal(converted.state, 'published')
  assert.notEqual(converted.oid, largeTip)
  assert.equal(read(original).size, 3 * 1024 * 1024)
  assert.ok(
    git(experiment.path, ['for-each-ref', '--format=%(objectname)', 'refs/swarm/local']).includes(
      largeTip
    )
  )
  assert.equal(
    sql("select count(*) from publications where mission='mosaic' and oid='" + largeTip + "'"),
    '0'
  )
  show('Oversized local experiment preserved, only the replacement was authorized')
  const contract = new Contract(dana, checker.path, root.seed, tipB)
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
  rmSync(sandbox, { recursive: true, force: true })
}
