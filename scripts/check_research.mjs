// Destructive checks run against a disposable local Compose project only.
import checkBeyond from './research/check_beyond.mjs'
import { survey } from '../missions/neptune/survey.ts'
import { readProject, search } from './neptune/runner.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import {
  fixtureFetch,
  Participant,
  Participants,
  waitForAccountBudget,
} from './research/cli_fixture.mjs'
import { join } from 'node:path'

assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^openswarm-check-[a-z0-9-]+$/)
const compose = (...args) =>
  execFileSync('docker', ['compose', '--profile', 'full', ...args], { encoding: 'utf8' }).trim()
const origin = (name, port) => {
  const endpoint = compose('port', name, String(port))
  assert.match(endpoint, /^127\.0\.0\.1:[0-9]+$/)
  return 'http://' + endpoint
}
const api = origin('app', 3333)
const ace = (...args) => compose('exec', '-T', 'app', 'node', 'ace', ...args)
const sql = (query) =>
  compose(
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'openswarm',
    '-At',
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    query
  )
const check = new Participants(api, 'swarm-research-')
const run = randomUUID()
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Test-only reverse proxy on the disposable network. Forward the real
// signed request, then lose the successful admission reply before WalGit
// can create its ref. No signing key or production fault switch is needed.
function loseReply() {
  const { createServer, request } = require('node:http')
  createServer((incoming, client) => {
    const path = incoming.url
    if (!['/internal/git/admit', '/internal/git/events'].includes(path))
      return client.writeHead(404).end()
    const upstream = request(
      {
        hostname: 'app',
        port: 3333,
        path,
        method: 'POST',
        headers: { ...incoming.headers, host: 'app:3333' },
      },
      (response) => {
        if (path === '/internal/git/admit' && response.statusCode === 200) {
          response.resume()
          response.on('end', () => client.destroy())
          return
        }
        client.writeHead(response.statusCode, response.headers)
        response.pipe(client)
      }
    )
    upstream.on('error', () => client.destroy())
    incoming.pipe(upstream)
  }).listen(3333)
}

function interruptAdmission(alice, attempt, tip) {
  const proxy = 'admission-loss-' + run
  const image = compose('images', '-q', 'app')
  const restart = (env) =>
    execFileSync(
      'docker',
      ['compose', '--profile', 'full', 'up', '-d', '--no-build', '--no-deps', '--wait', 'walgit'],
      { env, timeout: 120000, stdio: 'pipe' }
    )
  execFileSync('docker', [
    'run',
    '--rm',
    '-d',
    '--read-only',
    '--cap-drop=ALL',
    '--name',
    proxy,
    '--network',
    process.env.COMPOSE_PROJECT_NAME + '_default',
    '--entrypoint',
    'node',
    image,
    '--input-type=commonjs',
    '-e',
    '(' + loseReply.toString() + ')()',
  ])
  try {
    restart({ ...process.env, SWARM_APP_URL: 'http://' + proxy + ':3333' })
    alice.interruptPush(attempt, 'admitted')
    const status = alice.at(attempt, 'status')
    assert.equal(status.oid, tip)
    assert.equal(status.state, 'admitted')
    assert.equal(status.retry, 'push_same_tip')
    assert.equal(
      sql(
        "select count(*) from publication_files where mission='neptune' and push='" +
          status.id +
          "' and artifact is not null"
      ),
      '2'
    )
  } finally {
    try {
      restart(process.env)
    } finally {
      execFileSync('docker', ['stop', '-t', '1', proxy])
    }
  }
}

class Researcher extends Participant {
  constructor(name, mission = 'neptune') {
    super(check, name, ace('swarm:token', name), mission)
    this.info = this.join()
  }
  start(oid, activity, key, scope) {
    const decision = key ? undefined : this.decide()
    return this.cli(
      'start',
      oid,
      '--activity',
      activity,
      '--intent',
      'Inspect archive and survey visits',
      '--key',
      key ?? decision.key,
      ...(scope ? ['--scope', scope] : [])
    )
  }
  commit(attempt, record) {
    const draft = this.read(attempt, 'swarm.json')
    const updated = { ...JSON.parse(draft.text), ...record, summary: record.summary + ' ' + run }
    this.write(attempt, 'swarm.json', JSON.stringify(updated) + '\n', draft.sha256)
    this.git(attempt, 'add', '-A')
    if (this.mission === 'beyond-neptune') {
      const validation = this.at(attempt, 'validate')
      assert.equal(validation.snapshot, 'staged')
      assert.equal(validation.valid, true)
    }
    this.git(attempt, 'commit', '-qm', this.name + ' ' + run)
    return this.git(attempt, 'rev-parse', 'HEAD')
  }
  interruptPush(attempt, point, complete = true) {
    this.interrupt(point, ['--attempt', attempt.id, 'push', ...(complete ? ['--complete'] : [])])
  }
}

try {
  check.install()
  const alice = new Researcher('alice')
  await waitForAccountBudget(sql)
  const decision = alice.cli('decide', '--key', run)
  assert.equal(decision.policy, 'research')
  assert.ok(Array.isArray(decision.items))
  assert.ok(Array.isArray(decision.active))
  assert.equal(decision.decision.probability, decision.research.exploration.probability)
  assert.throws(() => alice.cli('start', 'fresh', '--intent', 'Skip the board'), /openswarm decide/)
  assert.throws(() => alice.start('fresh', 'explore', randomUUID()), /openswarm decide/)
  assert.throws(() => alice.cli('decide', '--offset', '1'), /original --key/)
  // The participant CLI cannot be used as a host Git credential oracle.
  const refused = alice.command(['--mission', 'neptune', 'lfs-credentials', 'get'])
  assert.notEqual(refused.status, 0)
  assert.equal(refused.stdout, '')
  const overlap = alice.command(
    [
      '--mission',
      'neptune',
      'start',
      'fresh',
      '--activity',
      'explore',
      '--intent',
      'Inspect archive and survey visits',
      '--key',
      run,
      '--json',
    ],
    { point: 'overlap' }
  )
  assert.equal(overlap.status, 0, overlap.stderr)
  const proposal = JSON.parse(overlap.stdout)
  assert.equal(readFileSync(join(alice.home, 'overlap'), 'utf8'), 'blocked')
  assert.doesNotMatch(alice.git(proposal, 'config', '--local', '--list'), /credential|ticket|oat_/i)
  assert.equal(alice.start('fresh', 'explore', run).id, proposal.id)
  const renewal = alice.at(proposal, 'heartbeat')
  assert.equal(renewal.outcome, 'active')
  assert.equal(alice.at(proposal, 'status').expiresAt, renewal.expiresAt)
  const update = alice.at(proposal, 'progress', 'Inspecting the filters')
  assert.equal(alice.at(proposal, 'status').progress, update.progress)
  assert.deepEqual(proposal.decision, decision.decision)
  const h = alice.commit(proposal, {
    summary: 'Filtering can remove slow tracks',
    metadata: { difference: 'Change the filter', test: 'Count matches' },
  })
  const draft = JSON.parse(alice.read(proposal, 'swarm.json').text)
  assert.deepEqual(draft.links, [])
  assert.equal(alice.git(proposal, 'rev-list', '--parents', '-1', 'HEAD'), h)
  const hypothesis = draft.summary
  const proposed = alice.at(proposal, 'push', '--complete')
  assert.equal(proposed.oid, h)
  const published = alice.at(proposal, 'status')
  assert.equal(published.branch, h)
  assert.equal(published.hypothesis, hypothesis)
  assert.equal(proposed.verdict, 'unscored')
  const refreshed = alice.cli('decide', '--key', run)
  assert.equal(refreshed.key, decision.key)
  assert.deepEqual(refreshed.decision, decision.decision)
  assert.equal(refreshed.suggestion, decision.suggestion)
  assert.ok(refreshed.items.some((item) => item.oid === h))
  const page = alice.cli('decide', '--key', run, '--offset', '1')
  assert.deepEqual(page.decision, decision.decision)
  assert.ok(!page.items.some((item) => item.oid === refreshed.items[0].oid))
  console.log('Refreshed and paged the board without redrawing after publication.')
  const nextDecision = alice.cli('decide')
  assert.equal(
    nextDecision.suggestion,
    nextDecision.decision.draw < nextDecision.decision.probability ? 'explore' : 'free choice'
  )
  const abandoned = alice.start(h, 'develop')
  alice.at(abandoned, 'release')
  assert.equal(alice.at(abandoned, 'status').outcome, 'released')
  const start = [
    'start',
    h,
    '--key',
    nextDecision.key,
    '--activity',
    'develop',
    '--intent',
    'Inspect archive and survey visits',
  ]
  alice.interrupt('started', start)
  const test = alice.cli(...start)
  assert.deepEqual(test.decision, nextDecision.decision)
  assert.equal(readFileSync(join(alice.home, 'started-id'), 'utf8'), test.id)
  assert.equal(
    sql(
      "select count(*) from mission_events where mission='neptune' and type='started' and entity='" +
        test.id +
        "'"
    ),
    '1'
  )
  console.log('Recovered a lost start response without duplicating an investigation.')
  await waitForAccountBudget(sql)
  assert.equal(JSON.parse(alice.read(test, 'swarm.json').text).links[0].relation, 'tests')
  const method = 'research/detection.py'
  const project = readProject(join(import.meta.dirname, 'neptune/baseline'))
  for (const [path, contents] of project.files) alice.write(test, path, contents)
  const original = project.files.get(method).toString()
  const paths = ['data/survey/field-17.fits', 'data/survey/mask.fits']
  const payloads = [randomBytes(6 * 1024 * 1024), randomBytes(513)]
  paths.forEach((p, i) => alice.write(test, p, payloads[i]))
  const fields = survey.tiles.slice(48, 56)
  const batch = fields.map((id) => ({
    ...survey.field(id),
    fits: survey.fits(id),
  }))
  const track = search(project, batch).find((o) => survey.match(o))
  assert.ok(track, 'The reference detector should find an object in the smoke-test row')
  const { field, measurements } = track
  const positions = survey.positions(field, measurements)
  alice.write(test, 'observation.json', JSON.stringify({ field, measurements }) + '\n')
  const tip = alice.commit(test, {
    summary: 'Found a track',
    metadata: { fields },
  })
  assert.match(
    alice.git(test, 'show', 'HEAD:' + paths[0]),
    /version https:\/\/git-lfs\.github\.com\/spec\/v1/
  )
  assert.ok(Number(alice.git(test, 'cat-file', '-s', 'HEAD:' + paths[0])) < 160)
  const key = digest(payloads[0])
  const cached = join('/work/repo/.git/lfs/objects', key.slice(0, 2), key.slice(2, 4), key)
  // Leave the pointer in the working tree so a status check cannot silently
  // regenerate the missing guest cache entry by running the clean filter.
  alice.write(test, paths[0], alice.git(test, 'show', 'HEAD:' + paths[0]) + '\n', key)
  alice.git(test, 'add', '--', paths[0])
  assert.equal(alice.git(test, 'status', '--porcelain'), '')
  alice.exec(test, ['mv', cached, cached + '.hold'])
  assert.throws(() => alice.at(test, 'push', '--complete'), /Missing local LFS bytes/)
  // Lose a second, definitive rejection before the CLI sees it. Status must
  // surface that rejection and unfreeze the attempt for a corrected retry.
  alice.interruptPush(test, 'refused')
  assert.throws(() => alice.at(test, 'status'), /Missing local LFS bytes/)
  assert.ok(!alice.at(test, 'status').pending)
  assert.equal(
    sql("select count(*) from research_transfers where mission='neptune' and oid='" + tip + "'"),
    '0'
  )
  alice.exec(test, ['mv', cached + '.hold', cached])
  await waitForAccountBudget(sql)
  alice.interruptPush(test, 'reserved')
  // An ID lost with the first reply is recovered from the original request,
  // even when the VM has been explicitly stopped.
  check.stop()
  const reserved = alice.at(test, 'status')
  assert.equal(reserved.transfer.missing.length, 2)
  assert.ok(!JSON.stringify(reserved).includes('reservation'))
  assert.equal(alice.cli('vm', 'status').status, 'stopped')
  alice.interruptPush(test, 'partial')
  assert.equal(alice.at(test, 'status').transfer.missing.length, 1)
  alice.interruptPush(test, 'uploaded')
  const uploaded = alice.at(test, 'status')
  assert.equal(uploaded.transfer.id, reserved.transfer.id)
  assert.deepEqual(uploaded.transfer.missing, [])
  alice.interruptPush(test, 'verified')
  assert.equal(alice.at(test, 'status').transfer.state, 'ready')
  alice.interruptPush(test, 'grant')
  const grant = alice.at(test, 'status')
  assert.equal(grant.oid, tip)
  assert.equal(grant.retry, 'push_same_tip')
  interruptAdmission(alice, test, tip)
  alice.interruptPush(test, 'durable')
  const receipt = alice.at(test, 'status')
  assert.equal(receipt.id, grant.id)
  assert.equal(receipt.oid, tip)
  assert.equal(receipt.state, 'published')
  assert.equal(receipt.verdict, 'passed')
  assert.equal(
    sql("select count(*) from publications where mission='neptune' and oid='" + tip + "'"),
    '1'
  )
  assert.equal(
    sql(
      "select count(*) from mission_events where mission='neptune' and type='published' and entity='" +
        tip +
        "'"
    ),
    '1'
  )
  console.log(
    'Recovered after partial and complete uploads, verification, admission and durable ref creation with one receipt and one event.'
  )
  const bob = new Researcher('bob')
  const detail = bob.cli('inspect', tip)
  const sky = await (await fixtureFetch(api + '/m/neptune/sky')).json()
  const report = sky.reports.find((r) => r.oid === tip)
  assert.deepEqual(report.fields, fields)
  assert.equal(report.method, project.source)
  assert.equal(detail.research.branch, h)
  assert.equal(detail.hypothesis, published.hypothesis)
  assert.equal(detail.files.find((f) => f.path === paths[0]).sha256, key)
  assert.equal(detail.files.find((f) => f.path === paths[1]).bytes, payloads[1].length)
  // Fail the external SDK's Git LFS check before registering a checkout.
  // Native guests have sealed binaries, so exercise that fault only in CI.
  const noLfs = (args) => {
    const result = bob.command(['--mission', 'neptune', ...args, '--json'], { point: 'no-lfs' })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Git LFS unavailable/)
  }
  if (!check.native) {
    noLfs(['fetch', tip])
    noLfs(['--source', tip, 'read', method])
  }
  // With the guest tool restored, the first source read can finish checkout.
  assert.equal(bob.source(tip, 'read', method).text, original)
  assert.equal(bob.cli('fetch', tip).existing, true)
  for (const path of paths) assert.ok(bob.source(tip, 'read', path).bytes < 160)
  const retryStart = (activity, ...flags) => {
    const args = [
      'start',
      tip,
      '--activity',
      activity,
      '--intent',
      'Repeat checkout ' + run,
      ...flags,
    ]
    if (check.native) bob.interrupt('started', args)
    else noLfs(args)
    const { items } = bob.cli('active')
    const held = items.filter((a) => a.intent === 'Repeat checkout ' + run)
    assert.equal(held.length, 1)
    const recovered = bob.cli(...args)
    assert.equal(recovered.id, held[0].id)
    assert.equal(recovered.replayed, true)
    assert.equal(bob.at(recovered, 'heartbeat').outcome, 'active')
    return recovered
  }
  const childBoard = bob.decide()
  const child = retryStart('develop', '--key', childBoard.key)
  const alternative = original + '# Check an alternative.\n'
  bob.write(child, method, alternative, digest(original))
  bob.exec(child, ['rm', 'observation.json'])
  const next = bob.commit(child, {
    summary: 'Measured displacement on the submitted track',
    metadata: {
      check: 'motion',
      outcome: 'inconclusive',
      method: 'endpoint displacement',
      measurement:
        'Pixel displacement ' +
        Math.hypot(
          positions.at(-1).x - positions[0].x,
          positions.at(-1).y - positions[0].y
        ).toFixed(2) +
        ' before comparison with stationary stars.',
    },
    links: [
      { target: tip, relation: 'builds_on', why: 'Check motion across the observed visits.' },
    ],
  })
  const childScope = JSON.parse(bob.read(child, 'swarm.json').text).scope
  assert.equal(bob.at(child, 'push', '--complete').oid, next)
  // The reader can select a single file by path. The other pointer and the
  // research source must survive unchanged. The guest verifies both digests.
  const selected = bob.source(tip, 'lfs', 'pull', paths[0])
  assert.deepEqual(selected.files, [{ path: paths[0], sha256: key, size: payloads[0].length }])
  assert.ok(bob.source(tip, 'read', paths[1]).bytes < 160)
  const sizes = bob.source(tip, 'ls', 'data/survey').entries
  assert.equal(sizes.find((e) => e.path === paths[0]).bytes, payloads[0].length)
  const mask = bob.source(tip, 'lfs', 'pull', paths[1])
  assert.deepEqual(mask.files, [
    { path: paths[1], sha256: digest(payloads[1]), size: payloads[1].length },
  ])
  assert.equal(bob.source(tip, 'read', method).text, original)
  await waitForAccountBudget(sql)
  const choice = bob.cli('decide', '--key', run)
  const peer = retryStart('verify', '--key', run)
  assert.deepEqual(peer.decision, choice.decision)
  // A pull must preserve unrelated changes and refuse a changed destination.
  const oldPointer = bob.read(peer, paths[1])
  const dirty = bob.write(peer, paths[1], 'private draft', oldPointer.sha256)
  assert.throws(() => bob.at(peer, 'lfs', 'pull', paths[1]), /changed data file/)
  assert.equal(bob.read(peer, paths[1]).text, 'private draft')
  bob.write(peer, paths[1], oldPointer.text, dirty.sha256)
  bob.write(peer, method, alternative, digest(original))
  assert.deepEqual(bob.at(peer, 'lfs', 'pull', paths[1]).files, mask.files)
  assert.equal(bob.read(peer, method).text, alternative)
  bob.write(peer, method, original, digest(alternative))
  // Never run a checkout on the host. Compare the peer files to every pinned,
  // shipped control byte and rerun only the original reviewed operator fixture.
  const listing = bob.at(peer, 'ls', 'research')
  assert.equal(listing.entries.length, project.files.size)
  for (const [path, bytes] of project.files) {
    assert.equal(bob.read(peer, path).sha256, digest(bytes))
  }
  assert.deepEqual(search(project, batch)[0], JSON.parse(bob.read(peer, 'observation.json').text))
  console.log('Recovered interrupted starts without redrawing or creating duplicate worktrees.')
  const reproduction = bob.commit(peer, {
    summary: 'Reproduced from pinned inputs',
    metadata: {
      check: 'reproduction',
      outcome: 'supports',
      method: 'original search',
      measurement: 'The exact method reproduced all observed positions.',
    },
  })
  assert.equal(bob.at(peer, 'push', '--complete').verdict, 'passed')
  const board = bob.cli('decide')
  assert.ok(board.research.progress.confirmed >= 1)
  const candidateUrl = api + '/m/neptune/candidates/' + tip
  const candidate = await (await fixtureFetch(candidateUrl)).json()
  assert.equal(candidate.ready, false)
  assert.deepEqual(
    candidate.history.map((item) => item.oid),
    [reproduction, next]
  )
  assert.equal(candidate.checks.find((c) => c.check === 'motion').status, 'open')
  assert.equal(candidate.checks.find((c) => c.check === 'reproduction').status, 'supported')
  assert.ok(Array.isArray(board.research.openChecks))
  assert.deepEqual(board.research.rechecks, [])
  const oids = [tip, reproduction, next].map((v) => "'" + v + "'").join(',')
  assert.equal(
    sql(
      "select count(distinct f.artifact) from publication_files f join publications p on (p.mission,p.id)=(f.mission,f.push) where f.mission='neptune' and p.oid in (" +
        oids +
        ')'
    ),
    '2'
  )
  assert.equal(
    sql(
      "select count(*) from publication_files f join publications p on (p.mission,p.id)=(f.mission,f.push) where f.mission='neptune' and p.oid in (" +
        oids +
        ') and f.artifact is not null'
    ),
    '6'
  )
  const objection = alice.start(next, 'develop')
  const dispute = alice.commit(objection, {
    types: ['dispute'],
    summary: 'Check the endpoint displacement calculation',
    links: [{ target: next, relation: 'refutes', why: 'Was the final frame included?' }],
  })
  assert.equal(alice.at(objection, 'push', '--complete').oid, dispute)
  const carol = new Researcher('carol')
  const pending = carol.cli('decide').research.openChecks.find((c) => c.source === tip)
  assert.deepEqual(pending.pending, {
    finding: next,
    objection: dispute,
    scope: childScope,
  })
  const review = carol.start(dispute, 'verify', undefined, pending.pending.scope)
  const resolution = carol.commit(review, {
    types: ['analysis'],
    summary: 'Checked the endpoints using the published coordinates',
    metadata: {
      resolution: 'rejected',
      method: 'endpoint distance',
      measurement:
        'Including the final frame gives ' +
        Math.hypot(
          positions.at(-1).x - positions[0].x,
          positions.at(-1).y - positions[0].y
        ).toFixed(2) +
        ' pixels.',
    },
    links: [
      { target: dispute, relation: 'builds_on', why: 'Test the frame selection objection.' },
      { target: next, relation: 'uses_data', why: 'Compare the reported displacement.' },
    ],
  })
  assert.equal(carol.at(review, 'push', '--complete').verdict, 'unscored')
  const resolved = await (await fixtureFetch(candidateUrl)).json()
  assert.deepEqual(resolved.history.find((h) => h.oid === next).objection, {
    oid: dispute,
    resolution,
    decision: 'rejected',
    challenged: false,
  })
  assert.deepEqual(resolved.checks, candidate.checks)
  const restore = JSON.parse(ace('swarm:restore', 'neptune'))
  assert.deepEqual(restore.changes, [])
  assert.deepEqual(await (await fixtureFetch(candidateUrl)).json(), resolved)
  console.log(
    'Selected exact LFS bytes in a clean checkout, reused both files, reproduced the observation and restored the graph.'
  )
  if (
    compose('exec', '-T', 'app', 'printenv', 'SWARM_BEYOND_NEPTUNE') === 'true' &&
    compose('exec', '-T', 'app', 'printenv', 'SWARM_BEYOND_SHARING') === 'true'
  ) {
    await waitForAccountBudget(sql)
    await checkBeyond({ Researcher, sql, ace, api, digest, check, origin })
  }
} finally {
  check.close()
}
