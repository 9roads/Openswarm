import { createHash, randomUUID } from 'node:crypto'
import { PassThroughClient } from 'google-auth-library'
import { Storage } from '@google-cloud/storage'
import encryption from '@adonisjs/core/services/encryption'
import db from '@adonisjs/lucid/services/db'
import swarm from '#config/swarm'
import SwarmException from '#exceptions/swarm_exception'
import type Mission from '#models/mission'
import logger from '@adonisjs/core/services/logger'
import Staging from '../artifacts/staging.js'
import type { StorageAction } from '#types/lfs'
import type { Artifact, ArtifactAllocation, Actor, Trx } from '#types/swarm'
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
    const [row] = await db.transaction(async (trx) => {
      await m.lock(trx, actor)
      // The first response can be lost either before or after session issuance.
      const previous: (Artifact & { expired: boolean | null }) | undefined = await trx
        .from('artifacts')
        .where({ mission: m.slug, owner: actor.owner, request_key: input.key })
        .select('*', trx.raw('upload_until <= clock_timestamp() AS expired'))
        .forUpdate()
        .first()
      if (!previous) return this.allocate(m, trx, actor.owner, [input])
      if (
        previous.sha256 !== input.sha256 ||
        Number(previous.size) !== input.size ||
        previous.media_type !== input.mediaType
      )
        throw new SwarmException('key_reused')
      if (previous.state !== 'pending' || previous.expired)
        throw new SwarmException('reservation_closed')
      if (previous.upload_until && !previous.upload_session)
        throw new SwarmException('artifact_unavailable', 503)
      return [previous]
    })
    const session = row.upload_session ?? (await this.#issue(row, input.size))
    const origin = swarm.emulator ? swarm.emulatorPublic : 'https://storage.googleapis.com'
    return { id: row.id, url: this.#sessionUrl(row, session, origin) }
  }

  #purpose(row: Pick<Artifact, 'owner' | 'staging'>) {
    return `swarm-upload:${swarm.bucket}:${row.owner}:${row.staging}`
  }

  #sessionUrl(row: Pick<Artifact, 'owner' | 'staging'>, session: string, origin: string) {
    const query = encryption.decrypt<string>(session, this.#purpose(row))
    if (!query) throw new SwarmException('artifact_unavailable', 503)
    return `${origin}/upload/storage/v1/b/${swarm.bucket}/o${query}`
  }

  async #issue(row: Pick<Artifact, 'id' | 'mission' | 'owner' | 'staging'>, size: number) {
    const { id, mission, owner, staging } = row
    const [uri] = await this.bucket
      .file(staging)
      .createResumableUpload({
        metadata: {
          contentType: 'application/octet-stream',
          contentLength: size,
          contentDisposition: 'attachment',
        },
        preconditionOpts: { ifGenerationMatch: 0 },
      })
      .catch(() => {
        throw new SwarmException('artifact_unavailable', 503)
      })
    // GCS sessions live for a week. Keep the encrypted query through the
    // cleanup grace period. Neither replay nor cancellation trusts a stored host.
    const sealed = encryption.encrypt(new URL(uri).search, '8d', this.#purpose(row))
    // Concurrent issuers may have contacted storage, but only the winning
    // session ever leaves the app. A verifier or collector can close the row
    // during the network call, in which case no session may be returned.
    const [grant] = await db
      .from('artifacts')
      .where({ mission, owner, id, staging, state: 'pending' })
      .update({
        upload_session: db.raw('coalesce(upload_session, ?)', [sealed]),
        upload_until: db.raw("coalesce(upload_until, clock_timestamp() + interval '168 hours')"),
      })
      .returning('upload_session')
    if (!grant) throw new SwarmException('reservation_closed')
    return grant.upload_session as string
  }

  // Both resumable and Basic transfers share the same ledger. The caller
  // holds the mission and actor locks across the complete reservation.
  async allocate(m: Mission, trx: Trx, owner: number, inputs: ArtifactAllocation[]) {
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
    const rows = inputs.map(({ sha256, size, mediaType, key }) => {
      const id = randomUUID()
      return {
        id,
        owner,
        mission,
        request_key: key,
        upload_session: null,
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

  // A transfer has at most four pending objects. Probe them outside the
  // transaction and retain the result for each requested upload action.
  async staging(mission: string, owner: number, pending: Artifact[]): Promise<Staging> {
    if (pending.some((r) => r.mission !== mission || r.owner !== owner || r.state !== 'pending'))
      throw new SwarmException('unknown_artifact', 404)
    const results = await Promise.allSettled(
      pending.map((row) => this.#generation(row.staging, row))
    )
    // A completed create-only PUT cannot be replaced. Retire all bad keys
    // in a single write without touching a concurrent verification claim.
    const staging = new Staging(pending, results)
    const failed = staging.failed()
    if (failed.length)
      await db
        .from('artifacts')
        .where({ mission, owner, state: 'pending' })
        .whereIn('id', failed)
        .update({ state: 'failed', error: 'wrong_artifact_size' })
    return staging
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
    const pending: Artifact[] = []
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
        pending.push(row)
      }
    }
    if (!pending.length) return verified
    const staging = await this.staging(m.slug, owner, pending)
    const { ids, sources } = staging.generations()
    const inlineLimit = 16 * 1024 * 1024
    // Completing a resumable upload consumes its sole session. Basic LFS
    // grants can be replayed and must keep their original retention deadline.
    const claimed: Artifact[] = await db.transaction(async (trx) => {
      await check?.(trx)
      const { rows } = await trx.rawQuery(
        `UPDATE artifacts a SET staging_generation=s.generation,state='verifying',
          upload_until=CASE WHEN upload_session IS NULL THEN upload_until END,upload_session=NULL,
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

  async writeAction(
    row: Artifact,
    expires: number,
    staging: Staging
  ): Promise<StorageAction | undefined> {
    // Recover a successful PUT whose response never reached the client.
    // Existence only skips the PUT. Completion still hashes both generations.
    if (row.state !== 'pending' || staging.has(row.id)) return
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

  async #cancelSession(row: Artifact) {
    if (!row.upload_session) return
    const origin = swarm.emulator ?? 'https://storage.googleapis.com'
    const response = await fetch(this.#sessionUrl(row, row.upload_session, origin), {
      method: 'DELETE',
      headers: { 'Content-Length': '0' },
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    await response.body?.cancel()
    // The GCS JSON API returns 499 for cancellation, 404/410 for a gone session.
    if (![499, 404, 410].includes(response.status))
      throw new SwarmException('artifact_unavailable', 503)
  }

  async collect(m: Mission) {
    const mission = m.slug
    await this.#cleanStaging(mission)
    const abandoned = await db.transaction(async (trx) => {
      await m.lock(trx)
      const rows: (Artifact & { expired: boolean | null })[] = await trx
        .from('artifacts')
        .where({ mission })
        .whereIn('state', ['pending', 'verified', 'failed', 'deleting'])
        .whereRaw("created_at<now()-interval '24 hours'")
        .select('*', trx.raw("upload_until < now()-interval '1 hour' AS expired"))
        .whereRaw(
          "(upload_session IS NOT NULL OR upload_until IS NULL OR upload_until<now()-interval '1 hour')"
        )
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
        .update({
          state: 'deleting',
          retry_at: trx.raw("clock_timestamp()+interval '10 minutes'"),
        })
      return rows
    })
    const deleted: string[] = []
    for (const row of abandoned) {
      try {
        // Once marked deleting, no retry can receive another grant. Cancel
        // an abandoned live session before inspecting or removing its bytes.
        if (!row.expired) await this.#cancelSession(row)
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
            UPDATE artifacts SET state='deleted',upload_session=NULL,upload_until=NULL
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
