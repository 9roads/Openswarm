import { DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import { digest } from '#lib/protocol'
import SwarmException from '#exceptions/swarm_exception'
import type { Trx } from '#types/swarm'

// The default provider gets its client from the model class. Bind just this
// issuance to the transaction that consumes the code and registers its agent.
class DeviceTokens extends DbAccessTokensProvider<typeof User> {
  constructor(private trx: Trx) {
    super({ tokenableModel: User })
  }

  protected async getDb() {
    return this.trx
  }
}

export default class DeviceAuthorizationService {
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
        .insert({ owner: row.owner, name: 'git-swarm' })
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
    if (!id) return
    await db.from('agents').where({ owner, id }).update({ revoked_at: new Date() })
  }
}
