import env from '#start/env'
import { digest } from '#lib/protocol'
import { safeEqual } from '@adonisjs/core/helpers'

const scopes = ['screening', 'editorial'] as const

export default {
  screening: new Set<string>(
    env.get('SWARM_SCREENING_BEYOND_NEPTUNE', true) ? ['beyond-neptune'] : []
  ),
  invites: new Map([
    [
      'beyond-neptune',
      {
        screening: env.get('SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE'),
        editorial: env.get('SWARM_EDITORIAL_TOKEN_BEYOND_NEPTUNE'),
      },
    ],
  ]),
  pageSize: 20,
  maxBytes: 32 * 1024,

  // Bind each access token to one mission, scope and invitation generation.
  grants(slug: string, authorization?: string) {
    const invites = this.invites.get(slug)
    if (!invites) return []
    // A shared secret would let either group register for the other's work.
    if (
      invites.screening &&
      invites.editorial &&
      safeEqual(invites.screening.release(), invites.editorial.release())
    )
      return []
    return scopes.flatMap((scope) => {
      const secret = invites[scope]?.release()
      if (!secret || secret.length < 32 || secret.trim() !== secret) return []
      if (authorization !== undefined && !safeEqual(authorization, 'Bearer ' + secret)) return []
      return [{ scope, ability: `edit:${slug}:${scope}:${digest(secret)}` }]
    })
  },
}
