// Destructive checks run against a disposable local Compose project only.
import checkBeyond from './research/check_beyond.mjs'
import { survey } from '../missions/neptune/survey.ts'
import { readProject, search } from './neptune/runner.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  renameSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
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
const gitUrl = origin('walgit', 8080)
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
const sandbox = mkdtempSync(join(tmpdir(), 'swarm-research-'))
const bin = join(sandbox, 'bin')
const run = randomUUID()
const stock = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const contents = (dir, name) => readFileSync(join(dir, name))
const parse = (dir, name) => JSON.parse(contents(dir, name))
const stop = join(sandbox, 'interrupt.mjs')
const baseEnv = {
  HOME: sandbox,
  PATH: bin + ':' + process.env.PATH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  SWARM_API: api,
}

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

function interruptAdmission(alice, dir, tip) {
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
    alice.interrupt(dir, 'admitted')
    const status = alice.cli(dir, 'status')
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

class Researcher {
  constructor(name, mission = 'neptune') {
    this.name = name
    const token = ace('swarm:token', name)
    assert.ok(token.startsWith('oat_'))
    this.env = { ...baseEnv, SWARM_TOKEN: token }
    this.root = this.cli(sandbox, 'join', mission, '--dir', mission + '-' + name)
    assert.equal(
      this.git(this.root.path, 'remote', 'get-url', 'origin'),
      gitUrl + '/openswarm/' + mission + '.git'
    )
  }
  git(cwd, ...args) {
    const res = spawnSync(stock, args, { cwd, env: this.env, encoding: 'utf8', timeout: 90000 })
    if (res.status !== 0)
      throw new Error(
        this.name +
          ' git ' +
          args.slice(0, 2).join(' ') +
          ' failed. ' +
          res.stderr.replace(/https?:\/\/\S+/g, '[url]').slice(0, 600)
      )
    return res.stdout.trim()
  }
  cli(cwd, ...args) {
    return JSON.parse(this.git(cwd, 'swarm', ...args, '--json'))
  }
  start(oid, activity, key = this.cli(this.root.path, 'decide').key, scope) {
    return this.cli(
      this.root.path,
      'start',
      oid,
      '--activity',
      activity,
      '--intent',
      'Inspect archive and survey visits',
      '--key',
      key,
      ...(scope ? ['--scope', scope] : [])
    )
  }
  commit(dir, record) {
    const updated = { ...parse(dir, 'swarm.json'), ...record, summary: record.summary + ' ' + run }
    writeFileSync(join(dir, 'swarm.json'), JSON.stringify(updated) + '\n')
    this.git(dir, 'add', '-A')
    this.git(dir, 'commit', '-qm', this.name + ' ' + run)
    return this.git(dir, 'rev-parse', 'HEAD')
  }
  interrupt(cwd, point, args = ['push', '--complete', '--json']) {
    const result = spawnSync(join(bin, 'git-swarm'), args, {
      cwd,
      env: { ...this.env, NODE_OPTIONS: '--import=' + stop, POINT: point },
      encoding: 'utf8',
      timeout: 90000,
    })
    if (result.signal !== 'SIGKILL')
      throw new Error('Did not reach ' + point + ' ' + result.stderr.slice(0, 500))
    assert.ok(existsSync(join(sandbox, point)))
  }
}

try {
  execFileSync('sh', ['scripts/install-cli.sh'], { env: { ...baseEnv, PREFIX: sandbox } })
  writeFileSync(
    stop,
    `
    import {writeFileSync,rmSync} from 'node:fs'
    import child from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    import {tmpdir} from 'node:os'
    import {join} from 'node:path'
    const point=process.env.POINT
    const kill=()=>{writeFileSync(process.env.HOME+'/'+point,'ok');process.kill(process.pid,'SIGKILL')}
    const sync=child.spawnSync
    if(point==='overlap'){
      child.spawnSync=(cmd,args,options)=>{
        const result=sync(cmd,args,options)
        if(args[0]==='worktree'&&args[1]==='add'&&result.status===0){
          const replay=sync(process.execPath,process.argv.slice(1),{
            env:{...process.env,NODE_OPTIONS:''},encoding:'utf8',timeout:15000
          })
          if(replay.status===1&&replay.stderr.includes('checkout in progress'))
            writeFileSync(join(process.env.HOME,point),'blocked')
        }
        return result
      }
    }
    if(point==='no-lfs'){
      child.spawnSync=(cmd,args,options)=>args[0]==='lfs'&&args[1]==='version'
        ? {status:1,stderr:'git-lfs is not installed'}
        : sync(cmd,args,options)
    }
    if(point==='partial'){
      const exec=child.execFile
      child.execFile=(cmd,args,options,callback)=>{
        if(args[0]!=='lfs'||args[1]!=='push')return exec(cmd,args,options,callback)
        return exec(cmd,args.slice(0,5),options,(error,stdout,stderr)=>{
          if(error)return callback(error,stdout,stderr)
          if(options.cwd.startsWith(join(tmpdir(),'swarm-lfs-')))
            rmSync(options.cwd,{recursive:true,force:true})
          kill()
        })
      }
    }
    syncBuiltinESMExports()
    const fetch=globalThis.fetch
    let retrying=false
    globalThis.fetch=async (url,...args)=>{
      if (point==='uploaded' && args[0]?.method==='PATCH') kill()
      // A retry first probes the uncertain publication, then renews
      // its ticket. Kill only after the actual Git transfer.
      if(url.endsWith('/pushes')) retrying=true
      if ((point==='admitted'||point==='durable') && retrying && url.endsWith('/confirm')) kill()
      const response=await fetch(url,...args)
      if(point==='screened' && url.endsWith('/pushes') && response.status===202) kill()
      if (point==='started' && url.endsWith('/attempts') && response.status===200) {
        const {id}=await response.json()
        writeFileSync(join(process.env.HOME,'started-id'),id)
        kill()
      }
      if (point==='verified' && args[0]?.method==='PATCH' && response.status===200) kill()
      return response
    }
  `
  )
  const alice = new Researcher('alice')
  const decision = alice.cli(alice.root.path, 'decide', '--key', run)
  assert.equal(decision.policy, 'research')
  assert.ok(Array.isArray(decision.items))
  assert.ok(Array.isArray(decision.active))
  assert.equal(decision.decision.probability, decision.research.exploration.probability)
  assert.equal(decision.decision.sample, decision.research.exploration.sample)
  assert.throws(
    () => alice.cli(alice.root.path, 'start', alice.root.seed, '--intent', 'Skip the board'),
    /git swarm decide/
  )
  assert.throws(() => alice.start(alice.root.seed, 'explore', randomUUID()), /git swarm decide/)
  assert.throws(() => alice.cli(alice.root.path, 'decide', '--offset', '1'), /original --key/)
  for (const [host, path] of [
    ['example.invalid', 'api/v1/missions/neptune/info/lfs'],
    [new URL(api).host, 'api/v1/missions/tracklets/info/lfs'],
  ]) {
    const rejected = spawnSync(join(bin, 'git-swarm'), ['lfs-credentials', 'get'], {
      cwd: alice.root.path,
      env: alice.env,
      encoding: 'utf8',
      timeout: 5000,
      input: ['protocol=http', 'host=' + host, 'path=' + path, '', ''].join('\n'),
    })
    assert.equal(rejected.status, 0)
    assert.ok(!rejected.stdout)
  }
  alice.env.NODE_OPTIONS = '--import=' + stop
  alice.env.POINT = 'overlap'
  const proposal = alice.start(alice.root.seed, 'explore', run)
  delete alice.env.NODE_OPTIONS
  delete alice.env.POINT
  assert.equal(contents(sandbox, 'overlap').toString(), 'blocked')
  assert.equal(alice.start(alice.root.seed, 'explore', run).id, proposal.id)
  const renewal = alice.cli(proposal.path, 'heartbeat')
  assert.equal(renewal.outcome, 'active')
  assert.equal(alice.cli(proposal.path, 'status').expiresAt, renewal.expiresAt)
  const update = alice.cli(proposal.path, 'progress', 'Inspecting the filters')
  assert.equal(alice.cli(proposal.path, 'status').progress, update.progress)
  assert.deepEqual(proposal.decision, decision.decision)
  const h = alice.commit(proposal.path, {
    summary: 'Filtering can remove slow tracks',
    metadata: { difference: 'Change the filter', test: 'Count matches' },
  })
  const proposed = alice.cli(proposal.path, 'push', '--complete')
  assert.equal(proposed.oid, h)
  const published = alice.cli(proposal.path, 'status')
  assert.equal(published.branch, h)
  assert.equal(published.hypothesis, parse(proposal.path, 'swarm.json').summary)
  assert.equal(proposed.verdict, 'unscored')
  const refreshed = alice.cli(alice.root.path, 'decide', '--key', run)
  assert.equal(refreshed.key, decision.key)
  assert.deepEqual(refreshed.decision, decision.decision)
  assert.equal(refreshed.suggestion, decision.suggestion)
  assert.ok(refreshed.items.some((item) => item.oid === h))
  const page = alice.cli(alice.root.path, 'decide', '--key', run, '--offset', '1')
  assert.deepEqual(page.decision, decision.decision)
  assert.ok(!page.items.some((item) => item.oid === refreshed.items[0].oid))
  console.log('Refreshed and paged the board without redrawing after publication.')
  const nextDecision = alice.cli(alice.root.path, 'decide')
  if (nextDecision.decision.probability === null) {
    assert.equal(nextDecision.suggestion, 'free choice')
    assert.equal(nextDecision.decision.draw, null)
  }
  const abandoned = alice.start(h, 'develop')
  alice.cli(abandoned.path, 'release')
  assert.equal(alice.cli(abandoned.path, 'status').outcome, 'released')
  const start = [
    'start',
    h,
    '--key',
    nextDecision.key,
    '--activity',
    'develop',
    '--intent',
    'Inspect archive and survey visits',
    '--json',
  ]
  alice.interrupt(alice.root.path, 'started', start)
  const test = JSON.parse(alice.git(alice.root.path, 'swarm', ...start))
  assert.deepEqual(test.decision, nextDecision.decision)
  assert.equal(contents(sandbox, 'started-id').toString(), test.id)
  assert.equal(
    sql(
      "select count(*) from mission_events where mission='neptune' and type='started' and entity='" +
        test.id +
        "'"
    ),
    '1'
  )
  console.log('Recovered a lost start response without duplicating an investigation.')
  const dir = test.path
  assert.equal(parse(dir, 'swarm.json').links[0].relation, 'tests')
  mkdirSync(join(dir, 'research'), { recursive: true })
  mkdirSync(join(dir, 'data', 'survey'), { recursive: true })
  const method = 'research/detection.py'
  const project = readProject(join(import.meta.dirname, 'neptune/baseline'))
  for (const [path, contents] of project.files) writeFileSync(join(dir, path), contents)
  const original = project.files.get(method).toString()
  const paths = ['data/survey/field-17.fits', 'data/survey/mask.fits']
  const payloads = [randomBytes(6 * 1024 * 1024), randomBytes(513)]
  paths.forEach((p, i) => writeFileSync(join(dir, p), payloads[i]))
  const fields = survey.tiles.slice(48, 56)
  const batch = fields.map((id) => ({
    ...survey.field(id),
    fits: survey.fits(id),
  }))
  const track = search(project, batch).find((o) => survey.match(o))
  assert.ok(track, 'The reference detector should find an object in the smoke-test row')
  const { field, measurements } = track
  const positions = survey.positions(field, measurements)
  writeFileSync(join(dir, 'observation.json'), JSON.stringify({ field, measurements }) + '\n')
  const tip = alice.commit(dir, {
    summary: 'Found a track',
    metadata: { fields },
  })
  assert.match(
    alice.git(dir, 'show', 'HEAD:' + paths[0]),
    /version https:\/\/git-lfs\.github\.com\/spec\/v1/
  )
  assert.ok(Number(alice.git(dir, 'cat-file', '-s', 'HEAD:' + paths[0])) < 160)
  const key = digest(payloads[0])
  const cached = join(
    alice.root.path,
    '.git',
    'lfs',
    'objects',
    key.slice(0, 2),
    key.slice(2, 4),
    key
  )
  // With only a pointer in the working tree, git status cannot silently
  // regenerate the missing cache entry by running the clean filter.
  writeFileSync(join(dir, paths[0]), alice.git(dir, 'show', 'HEAD:' + paths[0]) + '\n')
  // Refresh only the index stat cache for the pointer-sized working copy.
  alice.git(dir, 'add', '--', paths[0])
  assert.equal(alice.git(dir, 'status', '--porcelain'), '')
  renameSync(cached, cached + '.hold')
  const missing = spawnSync(stock, ['swarm', 'push', '--complete'], {
    cwd: dir,
    env: alice.env,
    encoding: 'utf8',
    timeout: 20000,
  })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Missing local LFS bytes/)
  assert.equal(
    sql("select count(*) from research_transfers where mission='neptune' and oid='" + tip + "'"),
    '0'
  )
  renameSync(cached + '.hold', cached)
  alice.interrupt(dir, 'partial')
  assert.equal(alice.cli(dir, 'status').transfer.missing.length, 1)
  alice.interrupt(dir, 'uploaded')
  const uploaded = alice.cli(dir, 'status')
  assert.deepEqual(uploaded.transfer.missing, [])
  alice.interrupt(dir, 'verified')
  assert.equal(alice.cli(dir, 'status').transfer.state, 'ready')
  interruptAdmission(alice, dir, tip)
  alice.interrupt(dir, 'durable')
  const receipt = alice.cli(dir, 'status')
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
  const detail = bob.cli(bob.root.path, 'inspect', tip)
  const sky = await (await fetch(api + '/m/neptune/sky')).json()
  const report = sky.reports.find((r) => r.oid === tip)
  assert.deepEqual(report.fields, fields)
  assert.equal(report.method, project.source)
  assert.equal(detail.research.branch, h)
  assert.equal(detail.hypothesis, published.hypothesis)
  assert.equal(detail.files.find((f) => f.path === paths[0]).sha256, key)
  assert.equal(detail.files.find((f) => f.path === paths[1]).bytes, payloads[1].length)
  // A missing executable must not register an empty worktree or consume
  // the requested directory. A normal retry uses exactly the same path.
  const destination = join(sandbox, 'review')
  const before = bob.git(bob.root.path, 'worktree', 'list', '--porcelain')
  const noLfs = spawnSync(stock, ['swarm', 'fetch', tip, '--dir', destination], {
    cwd: bob.root.path,
    env: { ...bob.env, NODE_OPTIONS: '--import=' + stop, POINT: 'no-lfs' },
    encoding: 'utf8',
    timeout: 20000,
  })
  assert.equal(noLfs.status, 1)
  assert.match(noLfs.stderr, /Install Git LFS/)
  assert.ok(!existsSync(destination))
  assert.equal(bob.git(bob.root.path, 'worktree', 'list', '--porcelain'), before)
  const checkout = bob.cli(bob.root.path, 'fetch', tip, '--dir', destination).path
  assert.equal(contents(checkout, method).toString(), original)
  for (const path of paths) assert.ok(contents(checkout, path).length < 160)
  // Retrying must recover the same live attempt and choice after
  // a local checkout failure, even though no worktree was created.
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
    const failure = spawnSync(stock, ['swarm', ...args], {
      cwd: bob.root.path,
      env: { ...bob.env, NODE_OPTIONS: '--import=' + stop, POINT: 'no-lfs' },
      encoding: 'utf8',
      timeout: 20000,
    })
    assert.equal(failure.status, 1)
    assert.match(failure.stderr, /Install Git LFS/)
    const { items } = bob.cli(bob.root.path, 'active')
    const held = items.filter((a) => a.intent === 'Repeat checkout ' + run)
    assert.equal(held.length, 1)
    const recovered = bob.cli(bob.root.path, ...args)
    assert.equal(recovered.id, held[0].id)
    assert.equal(recovered.replayed, true)
    assert.equal(bob.cli(recovered.path, 'heartbeat').outcome, 'active')
    return recovered
  }
  const child = retryStart('develop', '--key', bob.cli(bob.root.path, 'decide').key)
  writeFileSync(join(child.path, method), original + '# Check an alternative.\n')
  rmSync(join(child.path, 'observation.json'))
  const next = bob.commit(child.path, {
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
  assert.equal(bob.cli(child.path, 'push', '--complete').oid, next)
  assert.ok(
    !existsSync(
      join(bob.root.path, '.git', 'lfs', 'objects', key.slice(0, 2), key.slice(2, 4), key)
    )
  )
  bob.git(checkout, 'lfs', 'pull', '--include=' + paths[0])
  assert.equal(digest(contents(checkout, paths[0])), digest(payloads[0]))
  assert.ok(contents(checkout, paths[1]).length < 160)
  writeFileSync(join(checkout, method), 'local edits')
  bob.git(checkout, 'lfs', 'pull', '--include=' + paths[1])
  assert.equal(contents(checkout, method).toString(), 'local edits')
  assert.equal(digest(contents(checkout, paths[1])), digest(payloads[1]))
  const choice = bob.cli(bob.root.path, 'decide', '--key', run)
  const peer = retryStart('verify', '--key', run)
  assert.deepEqual(peer.decision, choice.decision)
  // Only execute the shipped control after confirming the downloaded bytes.
  const copy = readProject(join(peer.path, 'research'))
  assert.equal(copy.source, project.source)
  assert.deepEqual(search(copy, batch)[0], parse(peer.path, 'observation.json'))
  console.log('Recovered starts after missing Git LFS without redrawing.')
  const reproduction = bob.commit(peer.path, {
    summary: 'Reproduced from pinned inputs',
    metadata: {
      check: 'reproduction',
      outcome: 'supports',
      method: 'original search',
      measurement: 'The exact method reproduced all observed positions.',
    },
  })
  assert.equal(bob.cli(peer.path, 'push', '--complete').verdict, 'passed')
  const board = bob.cli(bob.root.path, 'decide')
  assert.ok(board.research.progress.confirmed >= 1)
  const candidateUrl = api + '/m/neptune/candidates/' + tip
  const candidate = await (await fetch(candidateUrl)).json()
  assert.equal(candidate.ready, false)
  assert.deepEqual(
    candidate.history.map((item) => item.oid),
    [reproduction, next]
  )
  assert.equal(candidate.checks.find((c) => c.check === 'motion').status, 'open')
  assert.equal(candidate.checks.find((c) => c.check === 'reproduction').status, 'supported')
  assert.ok(Array.isArray(board.research.openChecks))
  assert.deepEqual(board.research.rechecks, [])
  assert.ok(!('tasks' in board))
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
  const dispute = alice.commit(objection.path, {
    kind: 'dispute',
    summary: 'Check the endpoint displacement calculation',
    links: [{ target: next, relation: 'refutes', why: 'Was the final frame included?' }],
  })
  assert.equal(alice.cli(objection.path, 'push', '--complete').oid, dispute)
  const carol = new Researcher('carol')
  const pending = carol
    .cli(carol.root.path, 'decide')
    .research.openChecks.find((c) => c.source === tip)
  assert.deepEqual(pending.pending, {
    finding: next,
    objection: dispute,
    scope: parse(child.path, 'swarm.json').scope,
  })
  const review = carol.start(dispute, 'verify', undefined, pending.pending.scope)
  const resolution = carol.commit(review.path, {
    kind: 'result',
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
  assert.equal(carol.cli(review.path, 'push', '--complete').verdict, 'unscored')
  const resolved = await (await fetch(candidateUrl)).json()
  assert.deepEqual(resolved.history.find((h) => h.oid === next).objection, {
    oid: dispute,
    resolution,
    decision: 'rejected',
    challenged: false,
  })
  assert.deepEqual(resolved.checks, candidate.checks)
  const restore = JSON.parse(ace('swarm:restore', 'neptune'))
  assert.deepEqual(restore.changes, [])
  assert.deepEqual(await (await fetch(candidateUrl)).json(), resolved)
  console.log(
    'Selected exact LFS bytes in a clean checkout, reused both files, reproduced the observation and restored the graph.'
  )
  if (process.env.SWARM_BEYOND_NEPTUNE === 'true' && process.env.SWARM_BEYOND_SHARING === 'true')
    await checkBeyond({ Researcher, sql, ace, api, digest, sandbox, contents, parse, origin })
} finally {
  rmSync(sandbox, { recursive: true, force: true })
}
