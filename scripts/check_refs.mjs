// Exercise actual WalGit checkpoints with distinct commits. Use a throwaway
// RustFS prefix and an isolated, authenticated fixture for admission time.
import { createServer } from 'node:http'
import { execFileSync, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { createHmac, randomUUID, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'

if (process.argv[2] === 'fixture') {
  // This process lives only on the private test network. No production policy
  // or keys are used, and only the synthetic benchmark records are accepted.
  createServer(async (req, res) => {
    const chunks = []
    for await (const part of req) chunks.push(part)
    const raw = Buffer.concat(chunks).toString()
    const signature = createHmac('sha256', process.env.BENCH_SECRET)
      .update([req.headers['x-swarm-time'], req.url, raw].join('\n'))
      .digest('hex')
    if (req.url !== '/internal/git/admit' || signature !== req.headers['x-swarm-signature']) {
      res.writeHead(403).end()
      return
    }
    const { push, tip, tree, repo, files } = JSON.parse(raw)
    if (!/^bench\/refs[0-9]+$/.test(repo) || files['track.json'] !== '{"ids":["a","b","c","d"]}')
      return res.writeHead(422).end()
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ approved: push, tip, tree }))
  }).listen(3333)
} else {
  const project = process.env.COMPOSE_PROJECT_NAME
  assert.match(
    project ?? '',
    /^openswarm-check-[a-z0-9-]+$/,
    'Start an isolated openswarm-check-* stack'
  )
  const docker = (...args) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      timeout: 240000,
      maxBuffer: 40 << 20,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim()
  const run = randomUUID()
  const fixture = 'admission-' + run
  const prefix = 'ref-test/' + run + '/'
  const image = docker('compose', '--profile', 'full', 'images', '-q', 'walgit')
  assert.match(image, /^(?:sha256:)?[0-9a-f]{12,64}$/)
  const network = project + '_default'
  const secret = randomBytes(32).toString('hex')
  const httpKey = randomBytes(32).toString('hex')
  const ticketKey = randomBytes(32).toString('hex')
  const config = [
    '--network',
    network,
    '-v',
    resolve('docker/walgit.toml') + ':/etc/walgit/walgit.toml:ro',
    '-e',
    'WALGIT_LOCAL_TOKEN=' + randomUUID(),
    '-e',
    'WALGIT__STORE__PREFIX=' + prefix,
    '-e',
    'AWS_ACCESS_KEY_ID=openswarm-local',
    '-e',
    'AWS_SECRET_ACCESS_KEY=local-object-store',
  ]
  const gitEnv = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Pilot',
    GIT_COMMITTER_NAME: 'Pilot',
    GIT_AUTHOR_EMAIL: 'pilot@example.invalid',
    GIT_COMMITTER_EMAIL: 'pilot@example.invalid',
    GIT_AUTHOR_DATE: '2026-12-17T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-12-17T00:00:00Z',
  }
  const work = mkdtempSync(join(tmpdir(), 'swarm-refs-'))
  const git = (cwd, args, input) =>
    execFileSync('git', args, {
      cwd,
      env: gitEnv,
      input,
      encoding: 'utf8',
      maxBuffer: 40 << 20,
    }).trim()
  function corpus(n) {
    const dir = join(work, 'repo' + n)
    git(work, ['init', '-q', '--bare', '--template=', '-b', 'main', dir])
    const marks = join(work, 'marks' + n)
    const committer = 'committer Pilot <pilot@example.invalid> 1700000000 +0000\n'
    // Keep instructions out of the research graph. Retain the large shared
    // object in a research root so the pack size check catches retransmits.
    const input =
      'commit refs/heads/main\nmark :1\n' +
      committer +
      'data 5\nGuide\nM 100644 inline README.md\ndata 5\nGuide\n\n' +
      'commit refs/heads/import\nmark :2\n' +
      committer +
      'data 4\nRoot\nM 100644 inline sample.bin\ndata 524288\n'
    const records = []
    for (let i = 3; i <= n; i++) {
      const title = 'distinct commit ' + i
      records.push(
        'commit refs/heads/import\nmark :' +
          i +
          '\ncommitter Pilot <pilot@example.invalid> 1700000000 +0000\ndata ' +
          title.length +
          '\n' +
          title +
          '\nfrom :2\n\n'
      )
    }
    git(
      dir,
      ['fast-import', '--quiet', '--export-marks=' + marks],
      Buffer.concat([
        Buffer.from(input),
        randomBytes(524288),
        Buffer.from('\n\n' + records.join('') + 'done\n'),
      ])
    )
    // Install packed ref names only in this newly generated local fixture.
    const ids = readFileSync(marks, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ')[1])
    assert.equal(new Set(ids).size, n)
    const instructions = git(dir, ['rev-parse', 'refs/heads/main'])
    const base = git(dir, ['rev-parse', 'refs/heads/import'])
    git(dir, ['update-ref', '-d', 'refs/heads/import'])
    const refs = ids
      .filter((id) => id !== instructions)
      .sort()
      .map((id) => id + ' refs/swarm/c/' + id)
    writeFileSync(
      join(dir, 'packed-refs'),
      '# pack-refs with: sorted\n' + instructions + ' refs/heads/main\n' + refs.join('\n') + '\n'
    )
    assert.equal(Number(git(dir, ['for-each-ref', '--format=%(objectname)']).split('\n').length), n)
    const repo = 'bench/refs' + n
    const output = docker(
      'run',
      '--rm',
      ...config,
      '--user',
      process.getuid() + ':' + process.getgid(),
      '-v',
      dir + ':/repo',
      '-e',
      'GIT_CONFIG_COUNT=1',
      '-e',
      'GIT_CONFIG_KEY_0=safe.directory',
      '-e',
      'GIT_CONFIG_VALUE_0=/repo',
      image,
      'import',
      '--direct',
      '--from',
      '/repo',
      '--refs',
      'refs/heads/main',
      '--refs',
      'refs/swarm/c/*',
      '--history-pack',
      'false',
      '--commit-graph',
      'false',
      repo
    )
    if (output.includes('dropped by the ref filter') && !output.includes('0 dropped'))
      throw new Error('Incomplete import')
    docker(
      'run',
      '--rm',
      ...config,
      '-v',
      resolve('walgit/policy.json') + ':/policy:ro',
      '--entrypoint',
      'curl',
      image,
      '-fsS',
      '--aws-sigv4',
      'aws:amz:us-east-1:s3',
      '-u',
      'openswarm-local:local-object-store',
      '-T',
      '/policy',
      'http://rustfs:9000/openswarm-git/' + prefix + 'repos/' + repo + '/policy.json'
    )
    return { dir, repo, base }
  }

  let baseline
  async function measure(n) {
    const { dir, repo, base } = corpus(n)
    const container = 'wal-' + run + '-' + n
    const packs = []
    const proxy = createServer()
    const headers = [
      '-e',
      'SWARM_TICKET_KEY=' + ticketKey,
      '-e',
      'SWARM_RPC_KEY=' + httpKey,
      '-e',
      'SWARM_ADMISSION_KEY=' + secret,
      '-e',
      'SWARM_APP_URL=http://' + fixture + ':3333',
      '-e',
      'SWARM_REPOS=' + repo,
    ]
    docker(
      'run',
      '--rm',
      '-d',
      '--name',
      container,
      ...config,
      ...headers,
      '-p',
      '127.0.0.1::8080',
      image
    )
    try {
      const address = 'http://' + docker('port', container, '8080/tcp')
      for (let i = 0; i < 80; i++) {
        const ready = await fetch(address + '/readyz').catch(() => undefined)
        if (ready?.ok) break
        await delay(250)
      }
      const url = address + '/' + repo + '.git'
      const ticket = (tip) => {
        const payload = {
          aud: 'walgit:create',
          actor: 1,
          agent: randomUUID(),
          attempt: randomUUID(),
          action: 'publish',
          generation: 1,
          push: randomUUID(),
          repo,
          tip,
          base,
          baseRef: 'refs/swarm/c/' + base,
          destination: 'refs/swarm/c/' + tip,
          exp: Math.floor(Date.now() / 1000) + 600,
          files: ['swarm.json', 'track.json'],
          pack: 5 << 20,
          blob: 2 << 20,
          expanded: 20 << 20,
          objects: 64,
          record: 16384,
        }
        const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
        return encoded + '.' + createHmac('sha256', ticketKey).update(encoded).digest('base64url')
      }
      const authorization = 'Bearer ' + ticket('e'.repeat(40))
      const reads = []
      const read = async () => {
        const t = performance.now()
        const res = await fetch(url + '/info/refs?service=git-receive-pack', {
          headers: { authorization },
        })
        const data = await res.text()
        reads.push(performance.now() - t)
        assert.equal(res.status, 200)
        assert.equal(res.headers.get('cache-control'), 'private, no-store')
        assert.ok(data.includes(base + ' refs/swarm/c/' + base))
        assert.ok(data.length < 300)
        baseline ??= data.length
        assert.equal(data.length, baseline)
      }
      await read()
      const cold = reads.shift()
      for (let i = 0; i < 25; i++) await read()
      const warm = reads.sort((a, b) => a - b)[23]
      // Pass the stock client's command and pack unchanged through a local
      // measuring proxy. Neither the fixture nor the proxy logs credentials.
      proxy.on('request', async (req, res) => {
        const parts = []
        for await (const part of req) parts.push(part)
        let body
        if (req.method === 'POST') {
          body = Buffer.concat(parts)
          const offset = Number.parseInt(body.subarray(0, 4).toString(), 16) + 4
          const pack = body.subarray(offset)
          assert.equal(pack.subarray(0, 4).toString(), 'PACK')
          packs.push({ bytes: pack.length, objects: pack.readUInt32BE(8) })
        }
        const headers = { authorization: req.headers.authorization }
        if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
        const response = await fetch(address + req.url, { headers, method: req.method, body })
        res.writeHead(response.status, {
          'content-type': response.headers.get('content-type') ?? 'text/plain',
        })
        res.end(Buffer.from(await response.arrayBuffer()))
      })
      await new Promise((resolveListening) => proxy.listen(0, '127.0.0.1', resolveListening))
      const origin = 'http://127.0.0.1:' + proxy.address().port + '/' + repo + '.git'
      const input = git(dir, ['hash-object', '-w', '--stdin'], '{"ids":["a","b","c","d"]}')
      const tips = Array.from({ length: 4 }, (_, i) => {
        const meta = git(
          dir,
          ['hash-object', '-w', '--stdin'],
          JSON.stringify({
            v: 1,
            scope: 'toy-01',
            types: ['analysis'],
            summary: 'Bench ' + i,
            links: [],
          })
        )
        const tree = git(
          dir,
          ['mktree'],
          '100644 blob ' + meta + '\tswarm.json\n100644 blob ' + input + '\ttrack.json\n'
        )
        return git(dir, ['commit-tree', tree, '-p', base, '-m', 'Bench ' + i])
      })
      const push = async (tip) => {
        const ref = 'refs/swarm/c/' + tip
        const options = {
          cwd: dir,
          timeout: 60000,
          env: {
            ...gitEnv,
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'http.' + origin + '.extraheader',
            GIT_CONFIG_VALUE_0: 'Authorization: Bearer ' + ticket(tip),
          },
        }
        await promisify(execFile)(
          'git',
          ['push', '--porcelain', '--force-with-lease=' + ref + ':', origin, tip + ':' + ref],
          options
        )
      }
      const t = performance.now()
      const results = await Promise.allSettled(tips.map(push))
      const race = performance.now() - t
      const rejected = results.flatMap((r, i) => (r.status === 'rejected' ? [tips[i]] : []))
      assert.ok(rejected.length < tips.length, 'At least one concurrent create must succeed')
      for (const tip of rejected) await push(tip)
      for (const tip of tips) {
        const path = '/_swarm/ref'
        const time = String(Math.floor(Date.now() / 1000))
        const body = JSON.stringify({ repo, ref: 'refs/swarm/c/' + tip })
        const signature = createHmac('sha256', httpKey)
          .update([time, path, body].join('\n'))
          .digest('hex')
        const r = await fetch(address + path, {
          method: 'POST',
          headers: { 'x-swarm-time': time, 'x-swarm-signature': signature },
          body,
        })
        assert.equal((await r.json()).oid, tip)
      }
      assert.ok(packs.length >= tips.length, 'Missing captured pushes')
      assert.ok(
        packs.every((pack) => pack.bytes < 2048 && pack.objects === 4),
        'Git retransmitted parent data'
      )
      const rss = docker(
        'exec',
        container,
        'sh',
        '-c',
        "awk '/^VmHWM:/ { if ($2>m) m=$2 } END {print m}' /proc/[0-9]*/status"
      )
      const logs = docker('logs', container)
      const storeOps = logs.split('\n').filter((line) => line.includes('"backend":"s3"')).length
      assert.ok(Number(rss) > 0 && storeOps > 0, 'Missing server-side measurements')
      console.log(
        JSON.stringify({
          refs: n,
          advertisedBytes: baseline,
          coldMs: +cold.toFixed(2),
          warmP95Ms: +warm.toFixed(2),
          maxPackBytes: Math.max(...packs.map((pack) => pack.bytes)),
          objects: 4,
          parallel: tips.length,
          busyRetries: rejected.length,
          concurrentMs: +race.toFixed(2),
          peakServerKiB: Number(rss),
          rustfsLogOperations: storeOps,
        })
      )
    } catch (error) {
      console.error(docker('logs', '--tail', '6', container).slice(-1800))
      throw error
    } finally {
      proxy.close()
      docker('rm', '-f', container)
    }
  }

  try {
    docker(
      'run',
      '--rm',
      '-d',
      '--network',
      network,
      '--name',
      fixture,
      '-v',
      resolve('scripts/check_refs.mjs') + ':/fixture.mjs:ro',
      '-e',
      'BENCH_SECRET=' + secret,
      'node:24-bookworm-slim',
      'node',
      '/fixture.mjs',
      'fixture'
    )
    for (const n of [1002, 10002, 100002]) await measure(n)
  } finally {
    try {
      docker('rm', '-f', fixture)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }
}
