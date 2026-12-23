import env from '#start/env'
import { digest } from '#lib/protocol'
import { safeEqual } from '@adonisjs/core/helpers'

export default {
  screening: new Set<string>(
    env.get('SWARM_SCREENING_BEYOND_NEPTUNE', true) ? ['beyond-neptune'] : []
  ),
  invites: new Map([['beyond-neptune', env.get('SWARM_EDITOR_TOKEN_BEYOND_NEPTUNE')]]),
  sampleSize: 20,
  maxBytes: 32 * 1024,

  // Bind issued credentials to this invitation generation. Rotation invalidates
  // existing editor sessions without retaining the shared secret in the database.
  ability(slug: string, authorization?: string) {
    const secret = this.invites.get(slug)?.release()
    if (!secret || secret.length < 32 || secret.trim() !== secret) return null
    if (authorization !== undefined && !safeEqual(authorization, 'Bearer ' + secret)) return null
    return 'edit:' + slug + ':' + digest(secret)
  },
}
