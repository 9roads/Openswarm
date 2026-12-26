import { DbAccessTokensProvider } from '@adonisjs/auth/access_tokens'
import db from '@adonisjs/lucid/services/db'
import Agent from '#models/agent'
import User from '#models/user'
import type { Actor, Trx } from '#types/swarm'

const type = 'screening_grant'

// This provider has its own type, outside the API guard's auth_token namespace.
// Only the account permission is used. No bearer value is returned or stored by the CLI.
class AccountPermissions extends DbAccessTokensProvider<typeof User> {
  constructor(private trx: Trx) {
    super({ tokenableModel: User, type })
  }

  protected async getDb() {
    return this.trx
  }
}

export default class ScreeningGrant {
  private constructor(
    readonly mission: string,
    readonly owner: number,
    readonly id: string,
    readonly expiresAt: Date | null
  ) {}

  matches(grant: ScreeningGrant) {
    return this.id === grant.id && this.owner === grant.owner && this.mission === grant.mission
  }

  static #ability(mission: string, owner: number) {
    return 'skip-screening:' + mission + ':' + owner
  }

  static #scope(mission: string, owner: number) {
    return { type, name: mission, tokenable_id: owner }
  }

  static async account(mission: string, owner: number, trx?: Trx) {
    const rows = await (trx ?? db)
      .from('auth_access_tokens')
      .where(this.#scope(mission, owner))
      .whereRaw('(expires_at IS NULL OR expires_at > clock_timestamp())')
      .whereExists(
        (trx ?? db)
          .from('owners')
          .where({ id: owner, suspended: false })
          .whereNotNull('verified_at')
          .select('id')
      )
      .select('id', 'abilities', 'expires_at')
      .limit(2)
    if (rows.length !== 1 || rows[0].abilities !== JSON.stringify([this.#ability(mission, owner)]))
      return null
    return new ScreeningGrant(mission, owner, String(rows[0].id), rows[0].expires_at)
  }

  // Recheck the actor even for delayed publication. Account eligibility
  // cannot revive a revoked device or an expired contributor credential.
  static async active(mission: string, actor: Actor, trx?: Trx) {
    const grant = await this.account(mission, actor.owner, trx)
    if (!grant) return null
    const logins = await Agent.credentials(actor, trx).select('t.abilities').limit(2)
    return logins.length === 1 && logins[0].abilities === '["contribute"]' ? grant : null
  }

  // Both account creation and later changes hold the mission lock.
  static async issue(mission: string, owner: number, hours: number | undefined, trx: Trx) {
    const current = await this.account(mission, owner, trx)
    if (current) return current
    await this.revoke(mission, owner, trx)
    const user = await User.findOrFail(owner, { client: trx })
    const grant = await new AccountPermissions(trx).create(user, [this.#ability(mission, owner)], {
      name: mission,
      expiresIn: hours === undefined ? undefined : hours * 3600,
    })
    return new ScreeningGrant(mission, owner, String(grant.identifier), grant.expiresAt ?? null)
  }

  static async revoke(mission: string, owner: number, trx: Trx) {
    await trx.from('auth_access_tokens').where(this.#scope(mission, owner)).delete()
  }
}
