import { createHmac } from 'node:crypto'
const path = '/internal/reconcile'
const time = String(Math.floor(Date.now() / 1000))
const body = JSON.stringify({ audit: process.argv.includes('--audit') })
const key = process.env.SWARM_SCHEDULER_KEY ?? 'development-only-scheduler-change-before-launch'
const signature = createHmac('sha256', key).update([time, path, body].join('\n')).digest('hex')
const port = process.env.SWARM_SCHEDULER_PORT ?? '3333'
if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw new Error('Invalid scheduler port')
const r = await fetch('http://127.0.0.1:' + port + path, {
  method: 'POST',
  headers: {
    'accept': 'application/json',
    'content-type': 'application/json',
    'x-swarm-time': time,
    'x-swarm-signature': signature,
  },
  body,
  redirect: 'error',
})
const result = await r.json()
if (!r.ok) process.exitCode = 1
console.log(JSON.stringify(result.results ?? result.message ?? result.errors, null, 2))
