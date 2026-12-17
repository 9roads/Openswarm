import { Bouncer } from '@adonisjs/bouncer'
import db from '@adonisjs/lucid/services/db'
import type User from '#models/user'

export const delegateModeration = Bouncer.ability(async (user: User) =>
  Boolean(await db.from('owners').where({ id: user.id, moderator: true, suspended: false }).first())
)
