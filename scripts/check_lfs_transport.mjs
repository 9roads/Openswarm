// Exercise Basic transfer negotiation with stock Git LFS. The two HTTP
// origins below are test doubles. check_research.mjs covers the real app.
import { strict as assert } from 'node:assert'
import { randomBytes, createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createServer } from 'node:http'
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const exec = promisify(execFile)
const root = mkdtempSync(join(tmpdir(), 'swarm-lfs-protocol-'))
const objects = new Map()
const requests = []
const env = {
  PATH: process.env.PATH,
  HOME: root,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_REPLACE_OBJECTS: '1',
  PROBE_TOKEN: randomBytes(20).toString('hex'),
}
const authorization = 'Basic ' + Buffer.from('probe:' + env.PROBE_TOKEN).toString('base64')
const sha256 = (b) => createHash('sha256').update(b).digest('hex')
const git = async (cwd, ...args) => (await exec('git', args, { cwd, env, timeout: 60000 })).stdout
const listen = async (server) => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return 'http://127.0.0.1:' + server.address().port
}
const files = [randomBytes(6 * 1024 * 1024), randomBytes(440)]
const names = ['data/field-17.fits', 'data/mask.fits']
const ids = files.map(sha256)
let failures = 0
let lost = true
let expired = true
let corrupt = false
let interrupted = false
const storage = createServer(async (req, res) => {
  const id = req.url.slice(1)
  const size = files[ids.indexOf(id)]?.length
  const headers = req.headers
  requests.push({ method: req.method, size, headers: Object.keys(headers) })
  if (headers.authorization || !size) {
    failures++
    res.writeHead(403).end()
    return
  }
  if (expired) {
    res.writeHead(403).end()
    return
  }
  if (req.method === 'GET') {
    const blob = objects.get(id)
    if (!blob) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-length': size })
    if (interrupted) {
      res.write(blob.subarray(0, 20))
      res.destroy()
      return
    }
    res.end(corrupt ? Buffer.alloc(size) : blob)
    return
  }
  if (
    req.method !== 'PUT' ||
    headers['x-goog-content-length-range'] !== size + ',' + size ||
    headers['x-goog-if-generation-match'] !== '0' ||
    Number(headers['content-length']) !== size
  ) {
    failures++
    res.writeHead(400).end()
    return
  }
  if (objects.has(id)) {
    res.writeHead(412).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const blob = Buffer.concat(chunks)
  if (sha256(blob) !== id) {
    failures++
    res.writeHead(400).end()
    return
  }
  objects.set(id, blob)
  if (lost) {
    lost = false
    res.destroy()
    return
  }
  res.writeHead(200).end()
})
const store = await listen(storage)
const api = createServer(async (req, res) => {
  if (req.headers.authorization !== authorization) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="OpenSwarm"' }).end()
    return
  }
  if (!req.url.endsWith('/objects/batch')) {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = Buffer.concat(chunks)
  const query = JSON.parse(body)
  requests.push({ method: 'batch', size: body.length, headers: Object.keys(req.headers) })
  const op = query.operation
  const batch = query.objects.map(({ oid, size }) => {
    if (op === 'upload' && objects.has(oid)) return { oid, size }
    const header =
      op === 'upload'
        ? { 'x-goog-if-generation-match': '0', 'x-goog-content-length-range': size + ',' + size }
        : {}
    return {
      oid,
      size,
      authenticated: true,
      actions: { [op]: { href: store + '/' + oid, header, expires_in: 300 } },
    }
  })
  res
    .writeHead(200, { 'content-type': 'application/vnd.git-lfs+json' })
    .end(JSON.stringify({ transfer: 'basic', objects: batch }))
})
const endpoint = (await listen(api)) + '/api/v1/missions/neptune/info/lfs'
try {
  const author = join(root, 'author')
  const peer = join(root, 'peer')
  const config = async (cwd) => {
    for (const [k, v] of Object.entries({
      'core.hooksPath': '/dev/null',
      'user.name': 'Probe',
      'user.email': 'probe@example.invalid',
      'credential.useHttpPath': 'true',
      'credential.helper':
        '!f() { if test "$1" = get; then printf "username=probe\\npassword=%s\\n" "$PROBE_TOKEN"; fi; }; f',
      'lfs.url': endpoint,
      ['lfs.' + endpoint + '.access']: 'basic',
      'lfs.transfer.maxretries': '1',
      'lfs.concurrenttransfers': '1',
      'filter.lfs.clean': 'git-lfs clean -- %f',
      'filter.lfs.smudge': 'git-lfs smudge --skip -- %f',
      'filter.lfs.required': 'true',
      'filter.lfs.process': 'git-lfs filter-process --skip',
    }))
      await git(cwd, 'config', '--local', k, v)
  }
  console.log((await git(root, '--version')).trim(), (await git(root, 'lfs', 'version')).trim())
  await git(root, 'init', '--template=', '-q', author)
  await config(author)
  await git(author, 'remote', 'add', 'origin', endpoint.split('/api/')[0] + '/probe.git')
  mkdirSync(join(author, 'data'))
  writeFileSync(join(author, '.gitattributes'), 'data/** filter=lfs diff=lfs merge=lfs -text\n')
  for (const [i, name] of names.entries()) writeFileSync(join(author, name), files[i])
  await git(author, 'add', '.')
  await git(author, 'commit', '-qm', 'Research fixture')
  for (const [i, name] of names.entries())
    assert.equal(
      await git(author, 'show', 'HEAD:' + name),
      'version https://git-lfs.github.com/spec/v1\noid sha256:' +
        ids[i] +
        '\nsize ' +
        files[i].length +
        '\n'
    )
  const push = () => git(author, 'lfs', 'push', '--object-id', 'origin', ...ids)
  await assert.rejects(push)
  assert.equal(objects.size, 0)
  assert.ok(requests.some((r) => r.method === 'PUT'))
  expired = false
  try {
    await push()
  } catch {
    assert.equal(lost, false)
  }
  await push()
  assert.equal(objects.size, 2)
  await git(root, 'clone', '-q', '--no-checkout', '--no-local', author, peer)
  await config(peer)
  await git(peer, 'checkout', '-q', 'HEAD')
  await git(peer, 'lfs', 'pull', '--include=' + names[0])
  assert.equal(sha256(readFileSync(join(peer, names[0]))), ids[0])
  assert.ok(readFileSync(join(peer, names[1]), 'utf8').startsWith('version https://git-lfs'))
  assert.equal(requests.filter((r) => r.method === 'GET').length, 1)
  const second = () => git(peer, 'lfs', 'pull', '--include=' + names[1])
  const pointer = readFileSync(join(peer, names[1]))
  const dirty = 'preserve local edits'
  writeFileSync(join(peer, names[0]), dirty)
  interrupted = true
  await assert.rejects(second)
  interrupted = false
  assert.deepEqual(readFileSync(join(peer, names[1])), pointer)
  corrupt = true
  await assert.rejects(second)
  corrupt = false
  assert.deepEqual(readFileSync(join(peer, names[1])), pointer)
  assert.equal(readFileSync(join(peer, names[0]), 'utf8'), dirty)
  await second()
  assert.equal(sha256(readFileSync(join(peer, names[1]))), ids[1])
  assert.equal(readFileSync(join(peer, names[0]), 'utf8'), dirty)
  assert.ok(requests.filter((r) => r.method === 'batch').every((r) => r.size < 2048))
  assert.equal(failures, 0)
  console.log(JSON.stringify(requests))
  console.log(
    'Stock LFS clean, expiry, Basic PUT, lost acknowledgement, selective GET, interrupted and corrupt downloads and credential isolation passed.'
  )
} finally {
  api.close()
  storage.close()
  rmSync(root, { recursive: true, force: true })
}
