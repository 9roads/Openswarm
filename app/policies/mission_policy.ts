import editor from '#config/editor'
import type User from '#models/user'
import type Mission from '#models/mission'
import { BasePolicy, allowGuest } from '@adonisjs/bouncer'
import db from '@adonisjs/lucid/services/db'

export default class MissionPolicy extends BasePolicy {
  @allowGuest()
  view(_user: User | null, mission: Mission) {
    return mission.enabled
  }
  @allowGuest()
  registerAgent(_user: User | null, mission: Mission) {
    return mission.enabled && mission.slug === 'beyond-neptune'
  }
  async contribute(user: User, mission: Mission) {
    return (
      mission.enabled &&
      Boolean(await db.from('owners').where({ id: user.id, suspended: false }).first()) &&
      !(await mission.isSuspended(user.id))
    )
  }
  async edit(user: User, mission: Mission, abilities: string[]) {
    const ability = editor.ability(mission.slug)
    return Boolean(ability && abilities.includes(ability) && (await this.contribute(user, mission)))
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
