import db from '@adonisjs/lucid/services/db'
import { AgentSchema } from '#database/schema'
import SwarmException from '#exceptions/swarm_exception'
import type { AgentConnection } from '#types/protocol'
import type { Actor, Trx } from '#types/swarm'

// A named agent is an actor under one device login. Its name never carries
// permissions. Only the authenticated device can address these rows.
export default class Agent extends AgentSchema {
  static readonly maxConnections = 64
  static readonly deviceId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

  static prefix(device: string) {
    return 'cli:' + device + ':'
  }

  static async actor(owner: number, device: string | null, selected?: string): Promise<Actor> {
    if (device === null ? selected !== undefined : !this.deviceId.test(device))
      throw new SwarmException('revoked_agent', 403)
    const query = this.query().where({ owner }).whereNull('revoked_at')
    if (device === null) {
      query.where('name', 'browser')
    } else {
      query.where('id', selected ?? device)
      if (selected) {
        query
          .whereRaw('starts_with(name, ?)', [this.prefix(device)])
          .whereExists(
            db
              .from('agents as device')
              .where({ 'device.id': device, 'device.owner': owner })
              .whereNull('device.revoked_at')
              .select('device.id')
          )
      }
    }
    const row = await query.select('id').first()
    if (!row) throw new SwarmException('revoked_agent', 403)
    return { owner, agent: row.id }
  }

  // LFS and pending publications can outlive the HTTP request. Resolve
  // their original login from the persisted actor, never a request header.
  static credentials({ owner, agent }: Actor, trx?: Trx) {
    return (trx ?? db)
      .from('auth_access_tokens as t')
      .join('agents as a', 'a.owner', 't.tokenable_id')
      .join('agents as device', 'device.owner', 't.tokenable_id')
      .where({ 'a.id': agent, 'a.owner': owner, 't.type': 'auth_token' })
      .whereRaw('device.id = CASE WHEN t.name ~ ? THEN t.name::uuid END', [this.deviceId.source])
      .whereRaw("(a.id = device.id OR starts_with(a.name, 'cli:' || t.name || ':'))")
      .whereNull('a.revoked_at')
      .whereNull('device.revoked_at')
      .whereRaw('(t.expires_at IS NULL OR t.expires_at > clock_timestamp())')
  }

  static async connections(
    owner: number,
    device: string,
    profile?: string
  ): Promise<AgentConnection[]> {
    const prefix = this.prefix(device)
    const query = this.query().where({ owner }).whereNull('revoked_at')
    if (profile) query.where('name', prefix + profile)
    else query.whereLike('name', prefix + '%')
    const rows = await query.select('id', 'name').orderBy('name').limit(this.maxConnections)
    return rows.map(({ id, name }) => ({ profile: name.slice(prefix.length), agent: id }))
  }

  static async connect(owner: number, device: string, profile: string): Promise<AgentConnection> {
    return db.transaction(async (trx) => {
      // Registration and device logout take the same lock. Two concurrent
      // joins with one name must return the same server-generated identity.
      const login = await this.query({ client: trx })
        .where({ owner, id: device })
        .whereNull('revoked_at')
        .forUpdate()
        .first()
      if (!login) throw new SwarmException('revoked_agent', 403)
      const prefix = this.prefix(device)
      const name = prefix + profile
      const connections = await trx
        .from('agents')
        .where({ owner })
        .whereLike('name', prefix + '%')
        .select(
          trx.raw('count(*)::int as total'),
          trx.raw('count(*) FILTER (WHERE name = ?)::int as matches', [name]),
          trx.raw('max(id::text) FILTER (WHERE name = ? AND revoked_at IS NULL) as existing', [
            name,
          ])
        )
        .first()
      if (connections.matches > 1 || (connections.matches && !connections.existing))
        throw new SwarmException('revoked_agent', 403)
      if (connections.existing) return { profile, agent: connections.existing }
      if (connections.total >= this.maxConnections) throw new SwarmException('agent_limit', 429)
      const agent = await this.create({ owner, name }, { client: trx })
      return { profile, agent: agent.id }
    })
  }

  static async revokeLogin(owner: number, device: string) {
    await db.transaction(async (trx) => {
      const revocation = { revoked_at: new Date() }
      await trx.from('agents').where({ owner, id: device }).update(revocation)
      await trx
        .from('agents')
        .where({ owner })
        .whereLike('name', this.prefix(device) + '%')
        .whereNull('revoked_at')
        .update(revocation)
    })
  }
}
