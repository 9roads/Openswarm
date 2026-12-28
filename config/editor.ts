import { editorialMissions } from '#start/mission_features'
import { digest } from '#lib/protocol'
import { safeEqual } from '@adonisjs/core/helpers'

const scopes = ['screening', 'editorial'] as const

export default {
  screening: new Set<string>(
    editorialMissions.filter((mission) => mission.screening).map((mission) => mission.slug)
  ),
  invites: new Map(editorialMissions.map(({ slug, invites }) => [slug, invites])),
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
