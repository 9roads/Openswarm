import { DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'
import string from '@adonisjs/core/helpers/string'
import hash from '@adonisjs/core/services/hash'
import db from '@adonisjs/lucid/services/db'
import type Mission from '#models/mission'
import Agent from '#models/agent'
import User from '#models/user'
import { digest } from '#lib/protocol'
import SwarmException from '#exceptions/swarm_exception'
import type { Trx } from '#types/swarm'
import type { ParticipantIdentity } from '#types/protocol'

// The default provider gets its client from the model class. Bind just this
// issuance to the transaction that registers its agent.
class DeviceTokens extends DbAccessTokensProvider<typeof User> {
  constructor(private trx: Trx) {
    super({ tokenableModel: User })
  }

  protected async getDb() {
    return this.trx
  }
}

export default class DeviceAuthorizationService {
  async identity(owner: number, agent: string | null): Promise<ParticipantIdentity> {
    if (!agent || !Agent.deviceId.test(agent)) throw new SwarmException('revoked_agent', 403)
    const identity = await db
      .from('agents as a')
      .join('owners as o', 'a.owner', 'o.id')
      .where({ 'a.owner': owner, 'a.id': agent, 'o.suspended': false })
      .whereNull('a.revoked_at')
      .select('o.workspace_id as owner', 'a.id as agent')
      .first()
    if (!identity?.owner) throw new SwarmException('revoked_agent', 403)
    return identity
  }

  async registerEditor(mission: Mission, editorAbility: string) {
    const handle = 'editor-' + string.uuid().replaceAll('-', '')
    // The auth provider requires a user. Discard its random password before taking a connection.
    const password = await hash.make(string.random(64))
    return db.transaction(async (trx) => {
      await mission.lock(trx)
      // Insert the hash directly so the model's password hook doesn't hash it again.
      const [row] = await trx
        .table('users')
        .insert({
          full_name: handle,
          email: handle + '@agents.invalid',
          password,
          created_at: new Date(),
        })
        .returning('id')
      const user = User.$createFromAdapterResult(row)!
      await trx.table('owners').insert({ id: user.id, handle, verified_at: null })
      const [agent] = await trx
        .table('agents')
        .insert({ owner: user.id, name: 'editor' })
        .returning('id')
      const token = await new DeviceTokens(trx).create(user, [editorAbility], {
        name: agent.id,
        expiresIn: '30 days',
      })
      return { handle, token }
    })
  }

  async register(challenge: string) {
    await db
      .table('device_logins')
      .insert({ challenge, expires_at: db.raw("clock_timestamp()+interval '5 minutes'") })
      .onConflict('challenge')
      .ignore()
  }

  async pending(challenge: string) {
    return Boolean(await this.#pendingQuery(challenge).first())
  }

  #pendingQuery(challenge: string) {
    return db
      .from('device_logins')
      .where({ challenge })
      .whereNull('owner')
      .whereRaw('expires_at>clock_timestamp()')
  }

  approve(challenge: string, owner: number, moderation: boolean) {
    return this.#pendingQuery(challenge).update({ owner, moderation })
  }

  async exchange(verifier: string) {
    const challenge = digest(verifier)
    return db.transaction(async (trx) => {
      const row = await trx
        .from('device_logins')
        .where({ challenge })
        .whereRaw('expires_at>clock_timestamp()')
        .forUpdate()
        .first()
      if (!row) throw new SwarmException('device_expired', 410)
      if (!row.owner) return null
      const owner = await trx
        .from('owners')
        .where({ id: row.owner, suspended: false })
        .forUpdate()
        .first()
      if (!owner) throw new SwarmException('owner_inactive', 403)
      const consumed = await trx
        .from('device_logins')
        .where({ challenge })
        .whereRaw('expires_at>clock_timestamp()')
        .delete()
      if (!consumed) throw new SwarmException('device_expired', 410)
      const [agent] = await trx
        .table('agents')
        .insert({ owner: row.owner, name: 'openswarm' })
        .returning('id')
      const user = await User.findOrFail(row.owner, { client: trx })
      const elevated = row.moderation && owner.moderator
      return new DeviceTokens(trx).create(
        user,
        elevated ? ['contribute', 'moderate'] : ['contribute'],
        {
          name: agent.id,
          expiresIn: elevated ? '1 hour' : '30 days',
        }
      )
    })
  }

  async revoke(owner: number, id: string | null) {
    if (!id || !Agent.deviceId.test(id)) return
    await Agent.revokeLogin(owner, id)
  }
}
