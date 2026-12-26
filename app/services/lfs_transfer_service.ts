import editor from '#config/editor'
import SnapshotService from '#services/git/snapshot_service'
import { inject } from '@adonisjs/core'
import db from '@adonisjs/lucid/services/db'
import { isDeepStrictEqual } from 'node:util'
import swarm from '#config/swarm'
import { digest, sourceIds } from '#lib/protocol'
import ResearchTree, { researchLimits } from '#lib/research_tree'
import SwarmException from '#exceptions/swarm_exception'
import type Mission from '#models/mission'
import type { Actor, Attempt, Publication, Trx } from '#types/swarm'
import type { ResearchFile } from '#types/protocol'
import type { Transfer, ReservedObject } from '#types/lfs'
import type { LfsBatch, TransferInput } from '#validators/lfs'
import type { PushRequest } from '#validators/publication'
import CoordinationService from '#services/coordination_service'
import ArtifactVerificationService from '#services/artifact_verification_service'
import LfsAccessService from '#services/lfs_access_service'

@inject()
export default class LfsTransferService {
  constructor(
    private snapshots: SnapshotService,
    private coordination: CoordinationService,
    private artifacts: ArtifactVerificationService,
    private access: LfsAccessService
  ) {}

  async #active(
    trx: Trx,
    m: Mission,
    actor: Actor,
    input: Pick<Transfer, 'attempt' | 'generation' | 'base' | 'pending_base'>,
    sources: string[] = []
  ) {
    const attempt: Attempt = await trx
      .from('attempts')
      .where({
        mission: m.slug,
        id: input.attempt,
        owner: actor.owner,
        agent: actor.agent,
        generation: input.generation,
      })
      .forUpdate()
      .first()
    if (!attempt || !(await this.coordination.current(trx, m.slug, attempt)))
      throw new SwarmException('lease_lost')
    const base = input.pending_base ?? input.base
    const ancestors = new Map<string, string>()
    if (attempt.tip === base) return { anchor: base, ancestors }
    if (base === null || !editor.screening.has(m.slug)) throw new SwarmException('lease_lost')
    const active = trx
      .from('screenings as s')
      .where({
        's.mission': m.slug,
        's.owner': actor.owner,
        's.agent': actor.agent,
        's.attempt': attempt.id,
        's.generation': input.generation,
      })
      .whereIn('s.state', ['pending', 'approved'])
      .whereRaw('s.expires_at>clock_timestamp()')
      .select('s.id', 's.oid', 's.parent')
    const parent = active.clone().where({ 's.oid': base, 's.action': 'publish' })
    // Only a reservation citing more than its base needs the private chain.
    // UNION stops cycles. Each step stays within the agent's 20 active submissions.
    const rows =
      sources.length > 1
        ? await trx
            .from('chain')
            .withRecursive('chain', parent.union(active.join('chain', 's.id', 'chain.parent')))
            .whereIn('oid', sources)
            .select('id', 'oid')
        : await parent.limit(1)
    for (const row of rows) ancestors.set(row.oid, row.id)
    if (!ancestors.has(base)) throw new SwarmException('lease_lost')
    return { anchor: attempt.tip, ancestors }
  }

  // Keep the write gate separate from manifest validation. Restores and
  // exact receipt lookups must still work while uploads are paused.
  async #allow(m: Mission, tree: ResearchTree) {
    if (!tree.objects.length) return
    const { storage } = await m.service()
    if (!swarm.lfsWrites || storage?.sharing === false)
      throw new SwarmException('lfs_writes_paused', 403)
  }

  async prepare(m: Mission, actor: Actor, input: TransferInput) {
    const service = await m.service()
    if (!service.filePolicy) throw new SwarmException('lfs_unavailable', 404)
    const { record } = await this.snapshots.parse(m, { ...input, commit: '' })
    const tree = new ResearchTree(input.manifest)
    const mission = m.slug
    const { owner, agent } = actor
    const sources = sourceIds(input.base, record.links).sort()
    const fingerprint = digest(
      JSON.stringify([
        agent,
        input.attempt,
        input.generation,
        input.base,
        input.tip,
        input.filePolicy,
        tree.entries,
        sources,
        input.available,
      ])
    )
    const transfer = await db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const identity = { mission, owner, request_key: input.key }
      // A lost reservation reply is recoverable even after lease expiry or a
      // write pause. Status grants no upload, completion or publication rights.
      const existing = await trx
        .from('research_transfers')
        .where(identity)
        .select('id', 'fingerprint')
        .first()
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new SwarmException('key_reused')
        return existing.id
      }
      await this.#allow(m, tree)
      const { anchor, ancestors } = await this.#active(trx, m, actor, input, sources)
      // A child may cite any earlier private step of its own linear chain.
      // All references must be public and eligible at actual Git admission.
      const published = sources.filter((oid) => !ancestors.has(oid))
      if (published.length) {
        const visible = await trx
          .from('contributions')
          .where({ mission, visible: true })
          .whereIn('oid', published)
          .select('oid')
        if (visible.length !== published.length) throw new SwarmException('unknown_source', 422)
      }
      const [row] = await trx
        .table('research_transfers')
        .insert({
          ...identity,
          agent,
          attempt: input.attempt,
          generation: input.generation,
          base: anchor,
          pending_base: input.base !== null && ancestors.has(input.base) ? input.base : null,
          oid: input.tip,
          fingerprint,
          policy: input.filePolicy,
          manifest: JSON.stringify(input.manifest),
          expires_at: trx.raw("clock_timestamp()+interval '24 hours'"),
        })
        .returning('id')
      const { objects } = tree
      if (!objects.length) return String(row.id)
      const reusable = published.length
        ? await this.access.visible(
            mission,
            objects.map((o) => o.oid),
            published,
            trx
          )
        : []
      // One owner may reuse their own uncommitted uploads. Other owners
      // need provenance through a published contribution.
      const requested = objects.map((o) => [o.oid, o.size])
      const own = await trx
        .from('artifacts')
        .where({ mission, owner })
        .whereIn(['sha256', 'size'], requested)
        .whereIn('state', ['pending', 'verifying', 'verified'])
        .whereNotExists(
          trx.from('publication_files').where({ mission }).whereColumn('artifact', 'artifacts.id')
        )
        .select('sha256', 'size', 'id')
        .orderBy('id')
        .forUpdate()
      // Prefer the parent, then other cited ancestors in commit ID order,
      // matching promotion. A manifest has only one size per digest.
      const priority =
        input.base === null
          ? []
          : [input.base, ...sources.filter((oid) => oid !== input.base)].flatMap(
              (oid) => ancestors.get(oid) ?? []
            )
      const carried = priority.length
        ? await trx
            .from('transfer_objects')
            .where({ mission })
            .whereIn('transfer', priority)
            .whereIn(['oid', 'size'], requested)
            .distinctOn('oid')
            .orderBy('oid')
            .orderByRaw('array_position(?::uuid[], transfer)', [priority])
            .select('oid', 'size', 'artifact', 'source')
        : []
      const reservations = objects.map(({ oid, size }) => {
        const matches = (a: { sha256: string; size: string }) =>
          a.sha256 === oid && Number(a.size) === size
        const inherited = reusable.find(matches)
        const prior = carried.find((o) => o.oid === oid && Number(o.size) === size)
        const artifact = inherited?.id ?? prior?.artifact ?? own.find(matches)?.id
        if (!artifact && !input.available.includes(oid))
          throw new SwarmException('missing_local_lfs_bytes', 422)
        return {
          mission,
          transfer: row.id,
          oid,
          size,
          artifact,
          source: inherited?.source ?? prior?.source ?? null,
        }
      })
      const required = reservations
        .filter((item) => !item.artifact)
        // Basic transfers deduplicate the entire manifest with its own request key.
        .map(({ oid, size }) => ({
          sha256: oid,
          size,
          mediaType: 'application/octet-stream',
          key: null,
        }))
      const created = await this.artifacts.allocate(m, trx, owner, required)
      await trx.table('transfer_objects').multiInsert(
        reservations.map((item) => ({
          ...item,
          artifact: item.artifact ?? created.find((a) => a.sha256 === item.oid)!.id,
        }))
      )
      return String(row.id)
    })
    return this.status(m, actor, transfer)
  }

  async #find(m: Mission, actor: Actor, id: string, trx?: Trx): Promise<Transfer> {
    const transfer = await (trx ?? db)
      .from('research_transfers')
      .where({ mission: m.slug, id, owner: actor.owner, agent: actor.agent })
      .whereRaw('expires_at>clock_timestamp()')
      .first()
    if (!transfer) throw new SwarmException('unknown_transfer', 404)
    return transfer
  }

  async #objects(t: Transfer, trx?: Trx): Promise<ReservedObject[]> {
    const query = (trx ?? db)
      .from('transfer_objects as o')
      .join('artifacts as a', (j) =>
        j
          .on('a.mission', 'o.mission')
          .on('a.id', 'o.artifact')
          .on('a.sha256', 'o.oid')
          .on('a.size', 'o.size')
      )
      .where({ 'o.mission': t.mission, 'o.transfer': t.id })
      .select('a.*', 'o.source')
      .orderBy('a.id')
      .limit(researchLimits.lfs + 1)
    if (trx) query.forUpdate()
    const rows: ReservedObject[] = await query
    const { objects } = new ResearchTree(t.manifest)
    if (
      rows.length > researchLimits.lfs ||
      rows.length !== objects.length ||
      objects.some(
        (o) =>
          !rows.some(
            (r) =>
              r.sha256 === o.oid &&
              Number(r.size) === o.size &&
              (r.owner === t.owner || r.source !== null)
          )
      )
    )
      throw new SwarmException('manifest_mismatch', 422)
    const failed = rows.find((r) => !['pending', 'verifying', 'verified'].includes(r.state))
    if (failed) throw new SwarmException(failed.error ?? 'object_unavailable', 422)
    return rows
  }

  async status(m: Mission, actor: Actor, id: string) {
    const transfer = await this.#find(m, actor, id)
    const objects = await this.#objects(transfer)
    const pending = objects.filter((row) => row.state === 'pending')
    const staging = await this.artifacts.staging(m.slug, actor.owner, pending)
    const ready = objects.every((row) => row.state === 'verified')
    const state = transfer.completed_at ? (ready ? 'ready' : 'verifying') : 'uploading'
    return { id, missing: staging.missing(), state, expiresAt: transfer.expires_at }
  }

  async uploads(m: Mission, actor: Actor, id: string, requested?: LfsBatch['objects']) {
    const { storage } = await m.service()
    if (!swarm.lfsWrites || storage?.sharing === false)
      throw new SwarmException('lfs_writes_paused', 403)
    return db.transaction(async (trx) => {
      await m.lock(trx, actor)
      const t = await this.#find(m, actor, id, trx)
      await this.#active(trx, m, actor, t)
      if (t.completed_at) throw new SwarmException('transfer_closed', 409)
      const rows = await this.#objects(t, trx)
      const pending = rows.filter(
        (row) =>
          row.state === 'pending' &&
          requested?.some((o) => o.oid === row.sha256 && o.size === Number(row.size))
      )
      const expires = Date.now() + 300000
      if (pending.length) {
        // Keep staging keys until every action has expired. Lock rows first,
        // then sign only the requested objects after leaving the transaction.
        await trx
          .from('artifacts')
          .where({ mission: m.slug, owner: actor.owner, state: 'pending' })
          .whereIn(
            'id',
            pending.map((row) => row.id)
          )
          .update({
            upload_until: trx.raw('greatest(upload_until,?::timestamptz)', [new Date(expires)]),
          })
      }
      return { rows, expires, pending }
    })
  }

  async complete(m: Mission, actor: Actor, id: string) {
    const t = await this.#find(m, actor, id)
    if (t.completed_at) return this.status(m, actor, id)
    const check = async (trx: Trx) => {
      await m.lock(trx, actor)
      const active = await this.#find(m, actor, id, trx)
      await this.#active(trx, m, actor, active)
    }
    const objects = await db.transaction(async (trx) => {
      await check(trx)
      return this.#objects(t, trx)
    })
    await this.artifacts.completeObjects(m, actor.owner, objects, check)
    await db.transaction(async (trx) => {
      await check(trx)
      await trx
        .from('research_transfers')
        .where({ mission: m.slug, id, owner: actor.owner, agent: actor.agent })
        .whereNull('completed_at')
        .whereRaw('expires_at>clock_timestamp()')
        .update({ completed_at: trx.raw('clock_timestamp()') })
    })
    return this.status(m, actor, id)
  }

  async forTicket(m: Mission, actor: Actor, request: PushRequest, trx: Trx) {
    const t: Transfer = await trx
      .from('research_transfers')
      .where({
        mission: m.slug,
        owner: actor.owner,
        agent: actor.agent,
        request_key: request.key,
        attempt: request.attempt,
        generation: request.generation,
        oid: request.tip,
      })
      .where((q) => {
        if (request.base === null) q.whereNull('pending_base').whereNull('base')
        else q.whereRaw('coalesce(pending_base,base)=?', [request.base])
      })
      .whereNotNull('completed_at')
      .whereRaw('expires_at>clock_timestamp()')
      .forUpdate()
      .first()
    if (!t || !ResearchTree.accepts(t.policy)) throw new SwarmException('transfer_required', 422)
    await this.#allow(m, new ResearchTree(t.manifest))
    const rows = await this.#objects(t, trx)
    if (rows.some((r) => r.state !== 'verified' || !r.generation))
      throw new SwarmException('unverified_artifact', 422)
    return t.id
  }

  // Check storage outside the admission transaction. Pin the exact captured
  // artifact IDs and generations after rechecking permissions under the lock.
  async capture(m: Mission, p: Publication, manifest: ResearchFile[]) {
    if (!p.transfer) throw new SwarmException('transfer_required', 422)
    await this.#allow(m, new ResearchTree(manifest))
    const t = await this.#find(m, p, p.transfer)
    if (
      !t.completed_at ||
      !ResearchTree.accepts(t.policy) ||
      !isDeepStrictEqual(t.manifest, manifest)
    )
      throw new SwarmException('manifest_mismatch', 422)
    const rows = await this.#objects(t)
    await Promise.all(rows.map((row) => this.artifacts.assertPinned(row)))
    return rows
  }

  async pin(
    m: Mission,
    p: Publication,
    manifest: ResearchFile[],
    targets: string[],
    captured: ReservedObject[],
    trx: Trx
  ) {
    if (!p.transfer) throw new SwarmException('transfer_required', 422)
    const t = await this.#find(m, p, p.transfer, trx)
    await this.#allow(m, new ResearchTree(manifest))
    const rows = await this.#objects(t, trx)
    if (
      !isDeepStrictEqual(t.manifest, manifest) ||
      rows.some(
        (r, i) =>
          r.id !== captured[i]?.id ||
          r.generation !== captured[i].generation ||
          r.source !== captured[i].source ||
          r.state !== 'verified' ||
          !r.generation
      )
    )
      throw new SwarmException('generation_changed', 409)
    const inherited = rows.filter((r) => r.source !== null)
    if (inherited.length) {
      const sources = [...new Set(inherited.map((r) => r.source!))].sort()
      const allowed = await this.access.visible(
        m.slug,
        inherited.map((r) => r.sha256),
        sources,
        trx
      )
      if (
        inherited.some(
          (r) =>
            !targets.includes(r.source!) ||
            !allowed.some((a) => a.id === r.id && a.source === r.source)
        )
      )
        throw new SwarmException('unknown_source', 422)
    }
    const pins = manifest.map((file) => {
      const row = rows.find((r) => r.sha256 === file.lfs?.oid)
      return {
        mission: m.slug,
        push: p.id,
        path: file.path,
        blob: file.blob,
        sha256: file.sha256,
        bytes: file.bytes,
        lfs_oid: file.lfs?.oid ?? null,
        lfs_size: file.lfs?.size ?? null,
        artifact: row?.id ?? null,
        generation: row?.generation ?? null,
        source: row?.source ?? null,
      }
    })
    if (p.state === 'admitted') {
      const existing = await trx
        .from('publication_files')
        .where({ mission: m.slug, push: p.id })
        .orderByRaw('path COLLATE "C"')
        .limit(manifest.length + 1)
        .forUpdate()
      if (
        !isDeepStrictEqual(
          pins,
          existing.map((pin) => ({
            ...pin,
            lfs_size: pin.lfs_size === null ? null : Number(pin.lfs_size),
          }))
        )
      )
        throw new SwarmException('retention_mismatch', 409)
      return
    }
    await trx.table('publication_files').multiInsert(pins)
  }
}
