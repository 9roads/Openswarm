import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import { Bouncer } from '@adonisjs/bouncer'
import * as abilities from '#abilities/main'
import { policies } from '#generated/policies'
import MissionPolicy from '#policies/mission_policy'
import Mission from '#models/mission'
import User from '#models/user'
import SwarmException from '#exceptions/swarm_exception'
import type { LfsCredential, ReservedObject } from '#types/lfs'
import type { Trx } from '#types/swarm'

export default class LfsAccessService {
  issue(grant: LfsCredential) {
    return { token: encryption.encrypt(grant, '5m', 'swarm-lfs'), expiresIn: 300 }
  }

  async authorize(slug: string, password?: string) {
    const grant = password && encryption.decrypt<LfsCredential>(password, 'swarm-lfs')
    if (!grant || grant.mission !== slug) throw new SwarmException('invalid_lfs_credentials', 401)
    const m = await Mission.resolve({ slug })
    const { filePolicy } = await m.service()
    if (!filePolicy) throw new SwarmException('unknown_mission', 404)
    const { agent, owner, token } = grant
    const active = await db
      .from('auth_access_tokens as t')
      .join('agents as a', 'a.owner', 't.tokenable_id')
      .where({ 'a.id': agent, 'a.owner': owner, 't.id': token, 't.name': agent })
      .whereNull('a.revoked_at')
      .whereRaw('(t.expires_at IS NULL OR t.expires_at>now())')
      .first()
    if (!active) throw new SwarmException('invalid_lfs_credentials', 401)
    const user = await User.findOrFail(owner)
    await new Bouncer(user, abilities, policies).with(MissionPolicy).authorize('contribute', m)
    return { mission: m, grant }
  }

  // A download only needs one eligible original. An inherited reference
  // must additionally connect the cited publication to that original.
  async visible(
    mission: string,
    oids: string[],
    sources?: string[],
    trx?: Trx
  ): Promise<ReservedObject[]> {
    if (!oids.length) return []
    if (!sources) {
      const { rows } = await db.rawQuery(
        `
        SELECT matches.* FROM unnest(?::text[]) requested(oid)
        CROSS JOIN LATERAL (
          SELECT a.*,f.oid AS source FROM eligible_research_files f JOIN artifacts a
            ON (a.mission,a.id,a.sha256,a.size,a.generation,a.owner)=
               (f.mission,f.artifact,f.lfs_oid,f.lfs_size,f.generation,f.owner)
          WHERE f.mission=? AND f.source IS NULL AND f.lfs_oid=requested.oid AND a.state='verified'
          LIMIT 1
        ) matches`,
        [oids, mission]
      )
      return rows
    }
    // Walk only the requested provenance chains, never every descendant
    // of a popular dataset. A deep chain can cite the original directly.
    const { rows } = await (trx ?? db).rawQuery(
      `
      WITH RECURSIVE trail AS (
        SELECT DISTINCT f.oid AS origin,f.mission,f.owner,f.artifact,f.generation,
          f.lfs_oid,f.lfs_size,f.source,1 AS depth FROM eligible_research_files f
        WHERE f.mission=? AND f.oid=ANY(?::text[]) AND f.lfs_oid=ANY(?::text[])
        UNION
        SELECT t.origin,f.mission,f.owner,f.artifact,f.generation,
          f.lfs_oid,f.lfs_size,f.source,t.depth+1
        FROM trail t JOIN eligible_research_files f
          ON (f.mission,f.oid,f.artifact,f.generation,f.lfs_oid,f.lfs_size)=
             (t.mission,t.source,t.artifact,t.generation,t.lfs_oid,t.lfs_size)
        WHERE t.depth<256
      )
      SELECT DISTINCT ON (t.lfs_oid,t.lfs_size) a.*,t.origin AS source
      FROM trail t JOIN artifacts a
        ON (a.mission,a.id,a.sha256,a.size,a.generation,a.owner)=
           (t.mission,t.artifact,t.lfs_oid,t.lfs_size,t.generation,t.owner)
      WHERE t.source IS NULL AND a.state='verified'
      ORDER BY t.lfs_oid,t.lfs_size,t.depth,t.origin,a.id`,
      [mission, sources, oids]
    )
    return rows
  }
}
