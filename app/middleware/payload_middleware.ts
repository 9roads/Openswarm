import { createHmac, timingSafeEqual } from 'node:crypto'
import { OAuth2Client } from 'google-auth-library'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import BodyParser from '@adonisjs/core/bodyparser_middleware'
import bodyParserConfig from '#config/bodyparser'
import editor from '#config/editor'
import swarm from '#config/swarm'
import SwarmException from '#exceptions/swarm_exception'

export default class PayloadMiddleware {
  private identity = new OAuth2Client()

  private async scheduler(
    header: string | undefined,
    scheduler: { email: string; audience: string }
  ) {
    if (!header?.startsWith('Bearer ')) throw new SwarmException('scheduler_identity', 401)
    try {
      const ticket = await this.identity.verifyIdToken({
        idToken: header.slice(7),
        audience: scheduler.audience,
      })
      const claims = ticket.getPayload()
      if (!claims?.email_verified || claims.email !== scheduler.email)
        throw new Error('Invalid scheduler')
    } catch {
      throw new SwarmException('scheduler_identity', 401)
    }
  }

  private parser = new BodyParser(bodyParserConfig)

  // Control files are exact Git bytes. Normalizing the outer request's
  // strings would change their blob identities before preflight.
  private transferParser = new BodyParser({
    ...bodyParserConfig,
    json: { ...bodyParserConfig.json, trimWhitespaces: false, limit: '128kb' },
  })

  // Only a screened push may carry a complete 1 MiB UTF-8 snapshot.
  private snapshotParser = new BodyParser({
    ...bodyParserConfig,
    json: {
      ...bodyParserConfig.json,
      trimWhitespaces: false,
      convertEmptyStringsToNull: false,
      limit: '2304kb',
    },
  })

  async handle(ctx: HttpContext, next: NextFn) {
    const { request } = ctx
    const path = ctx.route?.pattern
    if (ctx.route?.name === 'missions.push' && editor.screening.has(ctx.params.mission))
      return this.snapshotParser.handle(ctx, next)
    if (ctx.route?.name === 'missions.transfers') return this.transferParser.handle(ctx, next)
    if (!path?.startsWith('/internal/')) return this.parser.handle(ctx, next)

    // Verify the exact bytes emitted by WalGit before JSON parsing.
    if (request.header('content-encoding') || request.url(true) !== path)
      throw new SwarmException('bad_signature', 401)
    const events = path === '/internal/git/events'
    const scheduler = path === '/internal/reconcile'
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of request.request) {
      length += chunk.length
      if (length > (events ? 512 : 128) * 1024) throw new SwarmException('payload_too_large', 413)
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks)
    if (scheduler && swarm.scheduler) {
      await this.scheduler(request.header('authorization'), swarm.scheduler)
    } else {
      const signature = request.header(events ? 'x-walgit-signature' : 'x-swarm-signature') ?? ''
      const time = request.header('x-swarm-time') ?? ''
      const key = events
        ? swarm.keys.events
        : scheduler
          ? swarm.keys.scheduler
          : swarm.keys.admission
      const mac = createHmac('sha256', key)
      if (!events) {
        if (!/^\d{10}$/.test(time) || Math.abs(Date.now() / 1000 - Number(time)) > 60)
          throw new SwarmException('stale_signature', 401)
        mac.update(`${time}\n${path}\n`)
      }
      const expected = Buffer.from((events ? 'sha256=' : '') + mac.update(raw).digest('hex'))
      if (
        Buffer.byteLength(signature) !== expected.length ||
        !timingSafeEqual(expected, Buffer.from(signature))
      ) {
        throw new SwarmException('bad_signature', 401)
      }
    }
    try {
      const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw))
      request.setInitialBody(events ? { events: body } : body)
    } catch {
      throw new SwarmException('invalid_json', 400)
    }
    return next()
  }
}
