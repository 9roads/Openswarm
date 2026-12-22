import { createHash, randomUUID } from 'node:crypto'
import { PassThroughClient } from 'google-auth-library'
import { Storage } from '@google-cloud/storage'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import SwarmException from '#exceptions/swarm_exception'
import type Mission from '#models/mission'
import logger from '@adonisjs/core/services/logger'
import type { StorageAction } from '#types/lfs'
import type { Artifact, Actor, Trx } from '#types/swarm'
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
    const { artifactPath } = await m.service()
    if (!artifactPath) throw new SwarmException('artifacts_disabled', 403)
    const [{ id, staging }] = await db.transaction(async (trx) => {
      await m.lock(trx, actor)
      return this.allocate(m, trx, actor.owner, [input])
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

  // Both resumable and Basic transfers share the same ledger. The caller
  // holds the mission and actor locks across the complete reservation.
  async allocate(m: Mission, trx: Trx, owner: number, inputs: ArtifactInput[]) {
    if (!inputs.length) return []
    const mission = m.slug
    const bytes = inputs.reduce((total, row) => total + row.size, 0)
    const { storage } = await m.service()
    const quota = await trx.from('artifact_usage').where({ mission, owner }).select('bytes').first()
    const pending = await trx
      .from('artifacts')
      .where({ mission, owner })
      .whereIn('state', ['pending', 'verifying'])
      .count('* as n')
      .first()
    if (
      Number(quota?.bytes ?? 0) + bytes > (storage?.owner ?? 1024 ** 3) ||
      Number(pending?.n) + inputs.length > 4
    )
      throw new SwarmException('artifact_quota', 429)
    await m.reserveArtifactBytes(trx, bytes, storage)
    await trx
      .table('artifact_usage')
      .insert({ mission, owner, bytes })
      .onConflict(['mission', 'owner'])
      .merge({ bytes: trx.raw('artifact_usage.bytes + excluded.bytes') })
    const rows = inputs.map(({ sha256, size, mediaType }) => {
      const id = randomUUID()
      return {
        id,
        owner,
        mission,
        sha256,
        size,
        media_type: mediaType,
        staging: `staging/${mission}/${id}`,
        object_key: `protected/${mission}/${id}`,
      }
    })
    await trx.table('artifacts').multiInsert(rows)
    return rows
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

  async #pendingGeneration(row: Artifact) {
    try {
      return await this.#generation(row.staging, row)
    } catch (error) {
      // A completed, create-only PUT cannot be replaced. Retire this
      // reservation so a corrected retry can allocate a new staging key.
      if (
        row.upload_until &&
        error instanceof SwarmException &&
        error.code === 'wrong_artifact_size'
      ) {
        await db
          .from('artifacts')
          .where({ mission: row.mission, id: row.id, state: 'pending' })
          .update({ state: 'failed', error: error.code })
      }
      throw error
    }
  }

  async complete(m: Mission, owner: number, id: string) {
    const key = { mission: m.slug, id, owner }
    const row: Artifact = await db.from('artifacts').where(key).first()
    if (!row) throw new SwarmException('unknown_artifact', 404)
    const verified = await this.completeObjects(m, owner, [row])
    return verified.get(id) ?? { id, state: 'verifying' }
  }

  // Capture storage generations without database locks. Recheck the
  // lease once for the manifest, then conditionally claim pending rows.
  async completeObjects(
    m: Mission,
    owner: number,
    objects: Artifact[],
    check?: (trx: Trx) => Promise<void>
  ) {
    const verified = new Map<string, ArtifactPointer>()
    const ids: string[] = []
    const sources: string[] = []
    for (const row of objects) {
      if (
        row.mission !== m.slug ||
        (row.owner !== owner && row.state !== 'verified') ||
        row.state === 'deleted' ||
        row.state === 'deleting'
      )
        throw new SwarmException('unknown_artifact', 404)
      if (row.state === 'failed') throw new SwarmException(row.error ?? 'verification_failed', 422)
      if (row.state === 'verified') {
        await this.assertPinned(row)
        verified.set(row.id, this.#pointer(row))
      } else if (row.state === 'pending') {
        ids.push(row.id)
        sources.push(await this.#pendingGeneration(row))
      }
    }
    if (!ids.length) return verified
    const inlineLimit = 16 * 1024 * 1024
    const claimed: Artifact[] = await db.transaction(async (trx) => {
      await check?.(trx)
      const { rows } = await trx.rawQuery(
        `UPDATE artifacts a SET staging_generation=s.generation,state='verifying',
          retry_at=CASE WHEN a.size>? THEN now() ELSE now()+interval '5 minutes' END
         FROM unnest(?::uuid[],?::text[]) s(id,generation)
         WHERE a.mission=? AND a.owner=? AND a.state='pending' AND a.id=s.id RETURNING a.*`,
        [inlineLimit, ids, sources, m.slug, owner]
      )
      return rows
    })
    const inline = claimed.filter((row) => Number(row.size) <= inlineLimit)
    const result = await this.#verify(m, inline)
    if (result.failure) throw result.failure
    for (const row of result.verified) verified.set(row.id, this.#pointer(row))
    return verified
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
    const { verified } = await this.#verify(m, queued)
    if (verified.length < queued.length)
      logger.warn(
        { mission: m.slug, pending: queued.length - verified.length },
        'Artifact verification incomplete'
      )
    return { checked: queued.length, verified: verified.length }
  }

  async #verify(m: Mission, rows: Artifact[]) {
    let failure: SwarmException | undefined
    const completed: { row: Artifact; generation: string | null; error: string | null }[] = []
    // Stream one file at a time outside SQL locks. A bad file must not
    // prevent the others from finishing or overwrite a concurrent result.
    for (const row of rows) {
      try {
        const generation = await this.#protect(row)
        completed.push({ row, generation, error: null })
      } catch (error) {
        if (error instanceof SwarmException && error.status < 500) {
          completed.push({ row, generation: null, error: error.code ?? 'verification_failed' })
          failure = error
        } else {
          // Leave temporary failures in verifying for the next worker.
          failure ??= new SwarmException('artifact_unavailable', 503)
        }
      }
    }
    const verified: Artifact[] = []
    if (!completed.length) return { verified, failure }
    const saved = await db.transaction(async (trx) => {
      await m.lock(trx)
      const { rows: updated }: { rows: { id: string }[] } = await trx.rawQuery(
        `UPDATE artifacts a SET generation=s.generation,error=s.error,
           state=CASE WHEN s.error IS NULL THEN 'verified' ELSE 'failed' END
         FROM jsonb_to_recordset(?::jsonb) AS
           s(id uuid,owner integer,source text,generation text,error text)
         WHERE a.mission=? AND a.id=s.id AND a.owner=s.owner
           AND a.staging_generation IS NOT DISTINCT FROM s.source
           AND (a.state='verifying' OR (a.state='verified' AND a.generation=s.generation))
         RETURNING a.id`,
        [
          JSON.stringify(
            completed.map(({ row, generation, error }) => ({
              id: row.id,
              owner: row.owner,
              source: row.staging_generation,
              generation,
              error,
            }))
          ),
          m.slug,
        ]
      )
      return new Set(updated.map((r) => r.id))
    })
    for (const { row, error } of completed) {
      if (!saved.has(row.id)) {
        failure ??= new SwarmException('artifact_changed')
        continue
      }
      if (error) continue
      verified.push(row)
      // A create-only signed PUT could recreate a deleted object while the
      // grant is live. Keep the staging generation until every grant is stale.
      if (row.upload_until) continue
      await this.bucket
        .file(row.staging)
        .delete({ ifGenerationMatch: row.staging_generation!, ignoreNotFound: true })
        .catch(() => {
          logger.warn(
            { mission: m.slug, artifact: row.id },
            'Staging object needs lifecycle cleanup'
          )
        })
    }
    return { verified, failure }
  }

  async #protect(row: Artifact) {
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
    return generation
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
    const { href } = await this.readAction(row)
    return { ...this.#pointer(row), url: href }
  }

  async readAction(row: Artifact): Promise<StorageAction> {
    const generation = row.generation!
    if (swarm.emulator)
      return {
        expires_in: 300,
        href: `${swarm.emulatorPublic}/storage/v1/b/${swarm.bucket}/o/${encodeURIComponent(row.object_key)}?alt=media&generation=${generation}`,
      }
    const [url] = await this.bucket.file(row.object_key, { generation }).getSignedUrl({
      action: 'read',
      version: 'v4',
      expires: Date.now() + 5 * 60000,
      responseDisposition: 'attachment',
      queryParams: { generation },
    })
    return { href: url, expires_in: 300 }
  }

  async staged(row: Artifact) {
    try {
      await this.#pendingGeneration(row)
      return true
    } catch (error) {
      if (error instanceof SwarmException && error.code === 'missing_generation') return false
      throw error
    }
  }

  async writeAction(row: Artifact, expires: number): Promise<StorageAction | undefined> {
    // Recover a successful PUT whose response never reached the client.
    // Existence only skips the PUT. Completion still hashes both generations.
    if (row.state !== 'pending' || (await this.staged(row))) return
    if (expires <= Date.now()) throw new SwarmException('action_expired', 409)
    const header = {
      'x-goog-content-length-range': row.size + ',' + row.size,
      'x-goog-if-generation-match': '0',
    }
    const [href] = swarm.emulator
      ? [
          swarm.emulatorPublic +
            '/' +
            swarm.bucket +
            '/' +
            row.staging +
            '?X-Goog-Algorithm=GOOG4-RSA-SHA256',
        ]
      : await this.bucket.file(row.staging).getSignedUrl({
          version: 'v4',
          action: 'write',
          expires,
          extensionHeaders: header,
        })
    return { href, header, expires_in: 300 }
  }

  async #cleanStaging(mission: string) {
    const rows: Artifact[] = await db
      .from('artifacts')
      .where({ mission, state: 'verified' })
      .whereRaw("upload_until < now()-interval '1 hour' AND retry_at<=now()")
      .orderBy('upload_until')
      .limit(8)
    const cleaned: [string, string][] = []
    const retry: string[] = []
    for (const row of rows) {
      try {
        if (!row.staging_generation) throw new Error('Unpinned staging object')
        const file = this.bucket.file(row.staging)
        try {
          const [current] = await file.getMetadata()
          if (String(current.generation) !== row.staging_generation)
            throw new SwarmException('generation_changed', 409)
          await file.delete({ ifGenerationMatch: row.staging_generation, ignoreNotFound: true })
        } catch (error) {
          if ((error as { code?: number }).code !== 404) throw error
        }
        cleaned.push([row.id, row.staging_generation])
      } catch {
        retry.push(row.id)
        logger.warn({ mission, artifact: row.id }, 'Staging cleanup needs retry')
      }
    }
    if (cleaned.length)
      await db
        .from('artifacts')
        .where({ mission, state: 'verified' })
        .whereIn(['id', 'staging_generation'], cleaned)
        .whereRaw("upload_until < now()-interval '1 hour'")
        .update({ upload_until: null })
    if (retry.length)
      await db
        .from('artifacts')
        .where({ mission, state: 'verified' })
        .whereIn('id', retry)
        .whereNotNull('upload_until')
        .update({ retry_at: db.raw("now()+interval '10 minutes'") })
  }

  async collect(m: Mission) {
    const mission = m.slug
    await this.#cleanStaging(mission)
    const abandoned: Artifact[] = await db.transaction(async (trx) => {
      await m.lock(trx)
      const rows = await trx
        .from('artifacts')
        .where({ mission })
        .whereIn('state', ['pending', 'verified', 'failed', 'deleting'])
        .whereRaw("created_at<now()-interval '24 hours'")
        .whereRaw("(upload_until IS NULL OR upload_until<now()-interval '1 hour')")
        .whereNotExists(
          trx.from('publication_files').where({ mission }).whereColumn('artifact', 'artifacts.id')
        )
        .whereNotExists(
          trx
            .from('transfer_objects as o')
            .join('research_transfers as t', (j) =>
              j.on('o.mission', 't.mission').on('o.transfer', 't.id')
            )
            .where('o.mission', mission)
            .whereColumn('o.artifact', 'artifacts.id')
            .whereRaw('t.expires_at>now()')
        )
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
              (name === row.object_key &&
                row.generation &&
                row.generation !== String(metadata.generation)) ||
              (name === row.staging &&
                row.staging_generation &&
                row.staging_generation !== String(metadata.generation))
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
