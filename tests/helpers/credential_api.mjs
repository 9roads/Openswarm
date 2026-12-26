// Preloaded in an isolated CLI process. A device approval and its first poll
// take no wall-clock time, and the synthetic API never opens a socket.
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import timers from 'node:timers/promises'

timers.setTimeout = async () => {}
syncBuiltinESMExports()

let polls = 0
globalThis.fetch = async (input, { method, headers, body }) => {
  const { origin, hostname, pathname } = new URL(input)
  const { EXPECT_API, FAULT, HOME } = process.env
  if (EXPECT_API && origin !== EXPECT_API) throw new Error('Wrong deployment')
  const grant = join(HOME, hostname + '.grant')
  if (FAULT === 'quota') return Response.json({ error: 'artifact_quota' }, { status: 429 })
  if (FAULT === 'throttle')
    return Response.json(
      { error: 'artifact_quota' },
      { status: 429, headers: { 'Retry-After': '4' } }
    )
  if (method === 'POST' && pathname === '/api/v1/devices')
    return Response.json({ path: '/authorize/' + JSON.parse(body).challenge })
  if (method === 'POST' && pathname === '/api/v1/tokens') {
    if (++polls === 1) return Response.json({ state: 'waiting' }, { status: 202 })
    if (polls === 2 && FAULT === 'limit')
      return new Response('private response', { status: 429, headers: { 'Retry-After': '37' } })
    if (polls > 2 || FAULT === 'expired')
      return Response.json({ error: 'device_expired' }, { status: 410 })
    const token = 'oat_' + randomUUID()
    const identity = { owner: randomUUID(), agent: randomUUID() }
    writeFileSync(grant, JSON.stringify({ token, identity }))
    if (FAULT === 'lost') throw new Error('Connection lost ' + token)
    if (FAULT === 'truncated') return new Response('{"token":"' + token)
    if (FAULT === 'malformed') return Response.json({})
    if (FAULT === 'gateway') return new Response('', { status: 502 })
    return Response.json({ token })
  }
  const active = existsSync(grant) && JSON.parse(readFileSync(grant, 'utf8'))
  if (!active || headers.authorization !== 'Bearer ' + active.token)
    return Response.json({ error: 'unauthorized' }, { status: 401 })
  if (pathname === '/api/v1/agents' && method === 'POST' && FAULT === 'agent_limit')
    return Response.json({ error: 'agent_limit' }, { status: 429 })
  if (pathname !== '/api/v1/tokens/current') throw new Error('Unexpected request')
  if (method === 'DELETE') {
    if (FAULT === 'forbidden') return Response.json({ error: 'forbidden' }, { status: 403 })
    rmSync(grant)
    return Response.json({ revoked: true })
  }
  if (FAULT === 'suspended') return Response.json({ error: 'revoked_agent' }, { status: 403 })
  return Response.json(active.identity)
}
