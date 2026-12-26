// Imported only into the credential-isolated contract client. Observe real HTTP
// exchanges and drop a reply at a precise point, without production fault flags.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const { HOME: home, SWARM_API: origin, POINT: point } = process.env
// The native CLI clears its inherited environment before boot. A simulated
// second CLI gets its own fresh copy of the isolated contract environment.
const invocation = { ...process.env, POINT: '' }
assert.match(origin ?? '', /^http:\/\/127\.0\.0\.1:[0-9]+$/)
const stop = () => {
  writeFileSync(join(home, point), 'ok', { mode: 0o600 })
  process.kill(process.pid, 'SIGKILL')
}
const send = globalThis.fetch
let granted = false
let received = false
globalThis.fetch = async (input, init) => {
  const url = new URL(input)
  const { pathname } = url
  const api = url.origin === origin && pathname.startsWith('/api/v1/')
  const method = init?.method ?? 'GET'
  if (api && point === 'uploaded' && method === 'PATCH') stop()
  if (
    api &&
    (point === 'admitted' || point === 'durable') &&
    granted &&
    received &&
    pathname.endsWith('/confirm')
  )
    stop()
  if (
    point === 'chunk' &&
    method === 'PUT' &&
    new Headers(init.headers).get('content-range')?.startsWith('bytes 8388608-')
  )
    stop()
  let response = await send(input, init)
  // These tight loops can exhaust the local limiter. Only a middleware
  // rejection of a JSON API call is replayable, never a stream or lost reply.
  if (
    api &&
    response.status === 429 &&
    response.headers.has('retry-after') &&
    (init?.body === undefined || typeof init.body === 'string')
  ) {
    const seconds = Number(response.headers.get('retry-after'))
    assert.ok(Number.isInteger(seconds) && seconds >= 0 && seconds <= 60)
    await response.body?.cancel()
    await delay((seconds + 1) * 1000)
    response = await send(input, { ...init, signal: AbortSignal.timeout(60000) })
  }
  if (!point) return response
  if (
    api &&
    point === 'refused' &&
    method === 'POST' &&
    pathname.endsWith('/transfers') &&
    response.status === 422
  )
    stop()
  if (method === 'POST' && pathname.endsWith('/git-receive-pack')) received = true
  if (!response.ok) return response
  if (point === 'joining' && method === 'POST' && pathname.endsWith('/git-upload-pack')) stop()
  if (!api && point === 'partial' && method === 'PUT') stop()
  if (!api) return response
  if (point === 'artifact-reserved' && method === 'POST' && pathname.endsWith('/artifacts')) stop()
  if (point === 'artifact-complete' && method === 'POST' && pathname.endsWith('/complete')) stop()
  if (pathname.endsWith('/pushes') && method === 'POST') {
    granted = true
    if (point === 'screened' && response.status === 202) stop()
    if (point === 'grant') stop()
  }
  if (point === 'reserved' && method === 'POST' && pathname.endsWith('/transfers')) stop()
  if (point === 'verified' && method === 'PATCH') stop()
  if (method === 'POST' && pathname.endsWith('/attempts')) {
    if (point === 'started') {
      const { id } = await response.json()
      writeFileSync(join(home, 'started-id'), id)
      stop()
    }
    if (point === 'overlap') {
      const replay = spawnSync(process.execPath, [...process.execArgv, ...process.argv.slice(1)], {
        env: invocation,
        encoding: 'utf8',
        timeout: 30000,
      })
      assert.equal(replay.status, 1, replay.stderr)
      assert.match(replay.stderr, /checkout in progress|busy|locked/)
      writeFileSync(join(home, point), 'blocked')
    }
  }
  return response
}
