import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import { inject } from '@adonisjs/core'
import SwarmException from '#exceptions/swarm_exception'
import WalgitService from '#services/git/walgit_service'
import { reference } from '#lib/protocol'

export default class UnpublishedTipsController {
  @inject()
  async show({ mission, params }: HttpContext, git: WalgitService) {
    const oid = params.oid
    if (
      oid === (await git.instructions(mission.repo)) ||
      (await db
        .from('publications')
        .where({ mission: mission.slug, oid })
        .whereIn('state', ['admitted', 'held', 'published'])
        .first()) ||
      (await git.ref(mission.repo, reference(oid))) !== null
    )
      throw new SwarmException('cannot_rewrite_published_tip')
    return { unpublished: true }
  }
}
