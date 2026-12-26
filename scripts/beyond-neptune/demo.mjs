// A separate localhost entrypoint. The normal server never imports this file or the fixture.
import 'reflect-metadata'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseArgs, parseEnv } from 'node:util'
import { Ignitor } from '@adonisjs/core/ignitor'
import { build } from 'vite'

const root = new URL('../../', import.meta.url)
const { values } = parseArgs({ options: { port: { type: 'string', default: '3345' } } })
const port = Number(values.port)
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw new Error('Use --port 0 through 65535')
const host = '127.0.0.1'
const home = '/m/beyond-neptune'

// The demo prompt targets the live pilot for downloads and device approval.
const pilot =
  process.env.APP_URL ?? parseEnv(readFileSync(new URL('.env.example', root), 'utf8')).APP_URL

// Ignore local application settings. Lucid still validates its configuration on boot.
Object.assign(process.env, {
  NODE_ENV: 'test',
  ENV_PATH: fileURLToPath(new URL('tmp/demo-env/', root)),
  HOST: host,
  PORT: String(port),
  APP_URL: pilot,
  APP_KEY: randomBytes(32).toString('hex'),
  LOG_LEVEL: 'warn',
  SESSION_DRIVER: 'memory',
  DB_HOST: host,
  DB_PORT: '1',
  DB_USER: 'offline',
  DB_PASSWORD: 'offline',
  DB_DATABASE: 'offline',
  DB_TEST_DATABASE: 'offline_test',
})
delete process.env.DEV_MODE
execFileSync(process.execPath, ['ace', 'codegen'], { stdio: 'inherit' })
process.env.NODE_ENV = 'production'
await build({ envDir: false, logLevel: 'warn' })
process.env.NODE_ENV = 'test'

const importer = (path) => import(path.startsWith('.') ? new URL(path, root).href : path)
const ignitor = new Ignitor(root, { importer }).tap((app) => {
  app.booting(async () => {
    await import('#start/env')
  })
  app.ready(async () => {
    const { default: participant } = await import('#config/participant')
    const { default: BeyondTransformer } = await import('#transformers/beyond_transformer')
    const { default: MissionMiddleware } = await import('#middleware/mission_middleware')
    const { default: Journal } = await import('#missions/beyond-neptune/beyond_journal_service')
    const { default: data } = await import('./demo_data.mjs')
    app.container.swap(Journal, () => data)
    app.container.swap(MissionMiddleware, () => ({
      async handle(ctx, next, options) {
        if (options?.slug !== 'beyond-neptune') return ctx.response.notFound()
        ctx.inertia.share({
          beyondDemo: true,
          swarmPrompt: ctx.inertia.always(
            BeyondTransformer.joinPrompt(participant.origin, participant.release)
          ),
        })
        return next()
      },
    }))
  })
  app.listen('SIGTERM', () => app.terminate())
  app.listen('SIGINT', () => app.terminate())
})

// Only dashboard reads and the compiled assets reach Adonis.
const pages =
  /^\/m\/beyond-neptune(?:\/(?:discoveries|research(?:\/[a-f0-9]{40})?|updates|graph))?\/?$/
const assets = /^\/assets\/[\w.-]+$/
await ignitor.httpServer().start((handler) => {
  const server = createServer((request, response) => {
    const path = request.url.split('?')[0]
    if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
    if (path === '/') return response.writeHead(302, { Location: home }).end()
    if (!pages.test(path) && !assets.test(path)) return response.writeHead(404).end()
    return handler(request, response)
  })
  server.once('listening', () => {
    console.log(`Beyond Neptune demo · http://${host}:${server.address().port}${home}`)
  })
  return server
})
