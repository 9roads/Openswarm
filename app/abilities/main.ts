import { Bouncer } from '@adonisjs/bouncer'
import type { AccessToken } from '@adonisjs/auth/access_tokens'
import db from '@adonisjs/lucid/services/db'
import type User from '#models/user'

export const delegateModeration = Bouncer.ability(async (user: User) =>
  Boolean(await db.from('owners').where({ id: user.id, moderator: true, suspended: false }).first())
)

export const identifyParticipant = Bouncer.ability(
  (user: User, token: AccessToken) => token.tokenableId === user.id && token.allows('contribute')
)
