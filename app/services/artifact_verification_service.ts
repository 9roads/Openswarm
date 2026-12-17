import { createHash, randomUUID } from 'node:crypto'
import { PassThroughClient } from 'google-auth-library'
import { Storage } from '@google-cloud/storage'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import SwarmException from '#exceptions/swarm_exception'
import type Mission from '#models/mission'
import logger from '@adonisjs/core/services/logger'
import type { Artifact, Actor } from '#types/swarm'
import type { ArtifactInput } from '#validators/artifact'
import type { ArtifactPointer } from '#lib/protocol'

export default class ArtifactVerificationService {
  private bucket = new Storage(
    swarm.emulator
      ? {
          apiEndpoint: swarm.emulator,
          projectId: 'openswarm-local',
          authClient: new PassThroughClient(),
        }
      : {}
  ).bucket(swarm.bucket)

  async reserve(m: Mission, actor: Actor, input: ArtifactInput) {
    const { owner } = actor
    const service = await m.service()
    if (!service.artifactPath) throw new SwarmException('artifacts_disabled', 403)
    const mission = m.slug
    const id = randomUUID()
    const staging = `staging/${mission}/${id}`
    await db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const quota = await trx.from('artifact_usage').where({ mission, owner }).first()
      const pending = await trx
        .from('artifacts')
        .where({ mission, owner })
        .whereIn('state', ['pending', 'verifying'])
        .count('* as n')
        .first()
      if (Number(quota?.bytes ?? 0) + input.size > 1024 ** 3 || Number(pending?.n) >= 4)
        throw new SwarmException('artifact_quota', 429)
      await m.reserveArtifactBytes(trx, input.size)
      await trx
        .table('artifact_usage')
        .insert({ mission, owner, bytes: input.size })
        .onConflict(['mission', 'owner'])
        .merge({ bytes: trx.raw('artifact_usage.bytes + excluded.bytes') })
      await trx.table('artifacts').insert({
        mission,
        owner,
        id,
        staging,
        object_key: `protected/${mission}/${id}`,
        sha256: input.sha256,
        size: input.size,
        media_type: input.mediaType,
      })
    })
    const [uri] = await this.bucket.file(staging).createResumableUpload({
      metadata: {
        contentType: 'application/octet-stream',
        contentLength: input.size,
        contentDisposition: 'attachment',
      },
      preconditionOpts: { ifGenerationMatch: 0 },
    })
    const upload = new URL(uri)
    const url = swarm.emulator ? swarm.emulatorPublic + upload.pathname + upload.search : uri
    return { id, url }
  }

  #pointer(row: Artifact): ArtifactPointer {
    return {
      v: 1,
      artifact: row.id,
      size: Number(row.size),
      sha256: row.sha256,
      mediaType: row.media_type,
    }
  }

  async #generation(key: string, row: Artifact) {
    const [metadata] = await this.bucket
      .file(key)
      .getMetadata()
      .catch((error) => {
        if (error.code === 404) throw new SwarmException('missing_generation', 409)
        throw new SwarmException('artifact_unavailable', 503)
      })
    const generation = String(metadata.generation)
    if (
      Number(metadata.size) !== Number(row.size) ||
      !Number.isSafeInteger(Number(generation)) ||
      Number(generation) <= 0
    ) {
      throw new SwarmException('wrong_artifact_size', 422)
    }
    return generation
  }

  async #hash(key: string, generation: string, row: Artifact) {
    const stream = this.bucket
      .file(key, { generation })
      .createReadStream({ decompress: false, end: Number(row.size) })
    const hasher = createHash('sha256')
    let length = 0
    for await (const chunk of stream) {
      length += chunk.length
      if (length > Number(row.size)) throw new SwarmException('artifact_overflow', 413)
      hasher.update(chunk)
    }
    if (length !== Number(row.size) || hasher.digest('hex') !== row.sha256)
      throw new SwarmException('digest_mismatch', 422)
  }

  async complete(m: Mission, owner: number, id: string) {
    const key = { mission: m.slug, id, owner }
    const row: Artifact = await db.from('artifacts').where(key).first()
    if (!row || row.state === 'deleted' || row.state === 'deleting')
      throw new SwarmException('unknown_artifact', 404)
    if (row.state === 'failed') throw new SwarmException(row.error ?? 'verification_failed', 422)
    if (row.state === 'verified') {
      await this.assertPinned(row)
      return this.#pointer(row)
    }
    const pending = { id, state: 'verifying' }
    if (row.state === 'verifying') return pending
    const source = await this.#generation(row.staging, row)
    const large = Number(row.size) > 16 * 1024 * 1024
    const [claimed] = await db
      .from('artifacts')
      .where({ ...key, state: 'pending' })
      .update({
        staging_generation: source,
        state: 'verifying',
        retry_at: db.raw(large ? 'now()' : "now()+interval '5 minutes'"),
      })
      .returning('*')
    if (!claimed || large) return pending
    return this.#verify(m, claimed)
  }

  async batch(m: Mission) {
    // Claim work in PostgreSQL, then stream with no SQL locks held. A killed
    // worker leaves the exact source generation available for a later retry.
    const queued: Artifact[] = await db.transaction(async (trx) => {
      const items = await trx
        .from('artifacts')
        .where({ mission: m.slug, state: 'verifying' })
        .whereRaw('retry_at<=now()')
        .orderBy('retry_at')
        .limit(2)
        .forUpdate()
        .skipLocked()
      if (!items.length) return items
      await trx
        .from('artifacts')
        .where({ mission: m.slug })
        .whereIn(
          'id',
          items.map((item) => item.id)
        )
        .update({ retry_at: trx.raw("now()+interval '10 minutes'") })
      return items
    })
    let verified = 0
    for (const row of queued) {
      try {
        await this.#verify(m, row)
        verified++
      } catch {
        logger.warn({ mission: m.slug, artifact: row.id }, 'Artifact verification incomplete')
      }
    }
    return { checked: queued.length, verified }
  }

  async #verify(m: Mission, row: Artifact) {
    try {
      return await this.#protect(m, row)
    } catch (error) {
      if (error instanceof SwarmException && error.status < 500) {
        await db
          .from('artifacts')
          .where({ mission: m.slug, id: row.id, state: 'verifying' })
          .update({ state: 'failed', error: error.code })
        throw error
      }
      throw new SwarmException('artifact_unavailable', 503)
    }
  }

  async #protect(m: Mission, row: Artifact) {
    const key = { mission: m.slug, id: row.id, owner: row.owner }
    const source = row.staging_generation
    if (!source || (await this.#generation(row.staging, row)) !== source)
      throw new SwarmException('generation_changed', 409)
    await this.#hash(row.staging, source, row)
    const target = this.bucket.file(row.object_key)
    try {
      await this.bucket.file(row.staging, { generation: source }).copy(target, {
        preconditionOpts: { ifGenerationMatch: 0 },
        contentDisposition: 'attachment',
        contentType: 'application/octet-stream',
      })
    } catch (error) {
      if ((error as { code?: number }).code !== 412) throw error
    }
    const generation = await this.#generation(row.object_key, row)
    await this.#hash(row.object_key, generation, row)
    if ((await this.#generation(row.staging, row)) !== source)
      throw new SwarmException('generation_changed', 409)
    await db.transaction(async (trx) => {
      await m.lock(trx)
      const current = await trx.from('artifacts').where(key).forUpdate().first()
      if (current.state === 'verified' && current.generation === generation) return
      if (current.state !== 'verifying' || current.staging_generation !== source)
        throw new SwarmException('artifact_changed')
      await trx.from('artifacts').where(key).update({ generation, state: 'verified' })
    })
    await this.bucket
      .file(row.staging)
      .delete({ ifGenerationMatch: source, ignoreNotFound: true })
      .catch(() => {
        logger.warn({ mission: m.slug, artifact: row.id }, 'Staging object needs lifecycle cleanup')
      })
    return this.#pointer(row)
  }

  async assertPinned(row: Artifact) {
    if (
      row.state !== 'verified' ||
      !row.generation ||
      (await this.#generation(row.object_key, row)) !== row.generation
    ) {
      throw new SwarmException('generation_changed', 409)
    }
  }

  async download(m: Mission, owner: number, id: string) {
    const mission = m.slug
    const published = db
      .from('contribution_artifacts as ca')
      .join('contributions as c', (j) => j.on('ca.mission', 'c.mission').on('ca.push', 'c.push'))
      .where({ 'ca.mission': mission, 'ca.artifact': id, 'c.visible': true })
      .select('ca.artifact')
    const row: Artifact = await db
      .from('artifacts')
      .where({ mission, id, state: 'verified' })
      .where((q) => q.where({ owner }).orWhereIn('id', published))
      .first()
    if (!row) throw new SwarmException('unknown_artifact', 404)
    await this.assertPinned(row)
    const generation = row.generation!
    if (swarm.emulator)
      return {
        ...this.#pointer(row),
        url: `${swarm.emulatorPublic}/storage/v1/b/${swarm.bucket}/o/${encodeURIComponent(row.object_key)}?alt=media&generation=${generation}`,
      }
    const [url] = await this.bucket.file(row.object_key, { generation }).getSignedUrl({
      action: 'read',
      version: 'v4',
      expires: Date.now() + 5 * 60000,
      responseDisposition: 'attachment',
      queryParams: { generation },
    })
    return { ...this.#pointer(row), url }
  }

  async collect(m: Mission) {
    const mission = m.slug
    const abandoned: Artifact[] = await db.transaction(async (trx) => {
      await m.lock(trx)
      const rows = await trx
        .from('artifacts')
        .where({ mission })
        .whereIn('state', ['pending', 'verified', 'failed', 'deleting'])
        .whereRaw("created_at<now()-interval '24 hours'")
        .whereRaw("(state<>'deleting' OR retry_at<=now())")
        .orderBy('created_at')
        .whereNotExists(
          trx
            .from('contribution_artifacts')
            .where({ mission })
            .whereColumn('artifact', 'artifacts.id')
        )
        .forUpdate()
        .skipLocked()
        .limit(8)
      if (!rows.length) return rows
      await trx
        .from('artifacts')
        .where({ mission })
        .whereIn(
          'id',
          rows.map((r) => r.id)
        )
        .update({ state: 'deleting', retry_at: trx.raw("clock_timestamp()+interval '10 minutes'") })
      return rows
    })
    const deleted: string[] = []
    for (const row of abandoned) {
      try {
        for (const name of [row.staging, row.object_key]) {
          const file = this.bucket.file(name)
          try {
            const [metadata] = await file.getMetadata()
            if (
              name === row.object_key &&
              row.generation &&
              row.generation !== String(metadata.generation)
            )
              throw new SwarmException('generation_changed')
            await file.delete({ ifGenerationMatch: metadata.generation })
          } catch (error) {
            if ((error as { code?: number }).code !== 404) throw error
          }
        }
        deleted.push(row.id)
      } catch (error) {
        const reason = error instanceof SwarmException ? error.code : 'storage_unavailable'
        logger.error({ mission, artifact: row.id, reason }, 'Artifact collection needs retry')
      }
    }
    await this.#refund(m, deleted)
    if (deleted.length !== abandoned.length) throw new SwarmException('collection_incomplete', 503)
    return deleted.length
  }

  // Return bytes only for completed deletions. A retry or a second collector
  // cannot refund the same reservation twice.
  async #refund(m: Mission, deleted: string[]) {
    if (!deleted.length) return
    const mission = m.slug
    await db.transaction(async (trx) => {
      await m.lock(trx)
      const { rowCount } = await trx.rawQuery(
        `
          WITH freed AS (
            UPDATE artifacts SET state='deleted'
            WHERE mission=? AND state='deleting' AND id=ANY(?::uuid[])
            RETURNING mission,owner,size
          ), amounts AS (
            SELECT mission,owner,sum(size) AS bytes FROM freed GROUP BY mission,owner
          ), refunds AS (
            UPDATE artifact_usage u SET bytes=u.bytes-f.bytes FROM amounts f
            WHERE (u.mission,u.owner)=(f.mission,f.owner) AND u.bytes>=f.bytes
            RETURNING u.owner
          )
          UPDATE missions SET artifact_bytes=artifact_bytes-total.bytes
          FROM (SELECT coalesce(sum(bytes),0) AS bytes FROM amounts) total
          WHERE slug=? AND artifact_bytes>=total.bytes
            AND (SELECT count(*) FROM amounts)=(SELECT count(*) FROM refunds)`,
        [mission, deleted, mission]
      )
      if (rowCount !== 1) throw new Error('Artifact usage ledger is inconsistent')
    })
  }
}
