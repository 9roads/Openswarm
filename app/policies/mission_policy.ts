import type { EditorScope } from '#types/editor'
import type { AccessToken } from '@adonisjs/auth/access_tokens'
import type ScreeningGrant from '../editorial/screening_grant.js'
import type User from '#models/user'
import type Mission from '#models/mission'
import { BasePolicy, allowGuest } from '@adonisjs/bouncer'
import db from '@adonisjs/lucid/services/db'

export default class MissionPolicy extends BasePolicy {
  @allowGuest()
  view(_user: User | null, mission: Mission) {
    return mission.enabled
  }
  async contribute(user: User, mission: Mission) {
    return (
      mission.enabled &&
      Boolean(await db.from('owners').where({ id: user.id, suspended: false }).first()) &&
      !(await mission.isSuspended(user.id))
    )
  }
  async edit(user: User, mission: Mission, scope: EditorScope, shared: boolean) {
    if (!shared && scope !== 'editorial') return false
    return this.contribute(user, mission)
  }
  skipScreening(user: User, mission: Mission, token: AccessToken, grant: ScreeningGrant) {
    return (
      grant.mission === mission.slug &&
      token.tokenableId === user.id &&
      grant.owner === user.id &&
      token.abilities.length === 1 &&
      token.abilities[0] === 'contribute'
    )
  }
  async moderate(user: User, mission: Mission) {
    return (
      mission.enabled &&
      Boolean(
        await db.from('owners').where({ id: user.id, suspended: false, moderator: true }).first()
      )
    )
  }
}
