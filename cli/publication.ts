import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { oidPattern, sourceIds, type MissionInfo, type ResearchRecord } from '../lib/protocol.js'
import RecordMetadata from '../lib/record_metadata.js'
import type { Attempt, AttemptState, Receipt, TransferStatus } from '../types/cli.js'
import { type Client, RequestError } from './client.js'
import type { Git } from './git.js'
import { AdmissionRefused } from './git_transport.js'
import { OutcomeUnknown } from './guest.js'
import type { ArtifactClient } from './artifacts.js'
import LfsClient from './lfs.js'
import Workspace, { State, uuid, type MissionWorkspace } from './workspace.js'

// A retry uses only the acknowledged base, the exact commit and the original
// completion intent. Tickets never enter the journal, stdout, or guest.
export default class Publication {
  readonly path: string
  readonly file: string
  constructor(
    private api: Client,
    private mission: MissionInfo,
    private workspace: MissionWorkspace,
    private state: AttemptState
  ) {
    this.path = '/missions/' + mission.slug
    this.file = workspace.path(state.id)
    const p = state.pending
    if (
      p &&
      (p.base !== state.base ||
        p.generation !== state.generation ||
        p.attempt !== state.id ||
        !oidPattern.test(p.tip) ||
        (p.id && !uuid.test(p.id)) ||
        (p.transfer && !uuid.test(p.transfer)))
    )
      throw new Error('Pending publication does not match this investigation.')
  }

  #save() {
    State.save(this.file, this.state)
  }

  #retire(reason: string) {
    // Keep the original request and receipt identifiers for inspection. This
    // only unlocks the draft. Never change its checkout or issue a push.
    const pending = this.state.pending!
    State.save(this.file + '.refused-' + randomUUID(), { pending, reason })
    delete this.state.pending
  }

  #refused(error: unknown): never {
    // Apply the same rule to a replay as the original request. A definitive
    // validation failure leaves the private commit available for correction.
    // Preserve receipts, fingerprint conflicts and unrecognized proxy errors.
    const pending = this.state.pending
    if (!pending || pending.id || !(error instanceof RequestError)) throw error
    // A size or quota refusal rolls back the entire reservation transaction.
    // A generic HTTP error or a refusal after allocation cannot establish that.
    const overLimit =
      pending.reservation &&
      !pending.transfer &&
      !pending.requesting &&
      ((error.status === 413 && ['slice_limit', 'record_limit'].includes(error.code)) ||
        (error.status === 429 && error.code === 'artifact_quota'))
    const invalid =
      [400, 404, 422].includes(error.status) &&
      !['key_reused', 'manifest_mismatch', 'request_failed', 'unknown_mission'].includes(error.code)
    if (overLimit || invalid || (error.status === 409 && error.code === 'lease_lost')) {
      this.#retire(error.code)
      this.#save()
    }
    throw error
  }

  #public() {
    const { pending, screenedParents, ...attempt } = this.state
    const receipt = pending && {
      id: pending.id,
      tip: pending.tip,
      complete: pending.complete,
      transfer: pending.transfer,
    }
    return {
      ...attempt,
      pending: receipt,
      operation: this.workspace.operation,
      handoff: this.workspace.handoff(attempt.id),
    }
  }

  #check(receipt: Receipt, expected: string) {
    if (receipt.id !== expected || receipt.oid !== this.state.pending?.tip)
      throw new Error('Publication identity changed. Preserve the journal and check the receipt.')
  }

  async #accept(receipt: Receipt, nextDraft?: (tip: string) => Promise<void>) {
    const state = this.state
    const pending = state.pending!
    const { tip, complete, hypothesis } = pending
    const screening = this.mission.screening
    this.#check(receipt, screening ? pending.transfer! : pending.id!)
    if (screening) state.screening = true
    if (
      !screening &&
      pending.refusal &&
      receipt.state === 'requested' &&
      receipt.retry === 'push_same_tip'
    ) {
      // WalGit refused this exact update and the app found neither an
      // admission nor a ref. Retain the receipt but allow a corrected draft.
      this.#retire(pending.refusal)
      const refused = { ...receipt, retry: 'correct_draft', error: pending.refusal }
      state.last = refused
      this.#save()
      return refused
    }
    const accepted =
      receipt.state === 'published' ||
      (screening && ['pending', 'waiting', 'approved'].includes(receipt.state))
    if (!accepted) {
      if (['rejected', 'expired', 'blocked'].includes(receipt.state)) {
        state.last = receipt
        delete state.pending
      }
      this.#save()
      return receipt
    }
    const ended = ['completed', 'lease_lost', 'restricted'].includes(receipt.completion ?? '')
    state.base = tip
    if (hypothesis) {
      if (screening && receipt.state !== 'published') {
        state.screenedParents ??= {}
        state.screenedParents[tip] = { branch: state.branch, hypothesis: state.hypothesis }
      }
      state.branch = tip
      state.hypothesis = hypothesis
    }
    delete state.pending
    state.last = receipt
    state.closing = Boolean(screening && complete && !ended)
    if (ended) state.outcome = receipt.completion!
    this.#save()
    // Reconciliation is host-only. A later guest operation must never reset a
    // file touched after the original commit, even if the response was lost.
    if (nextDraft && !complete && !ended) {
      try {
        await nextDraft(tip)
      } catch (error) {
        if (error instanceof OutcomeUnknown)
          throw new OutcomeUnknown(
            'Submission ' +
              receipt.id +
              ' recorded. Do not repeat the push. Inspect swarm.json and check openswarm status before recovering operation ' +
              this.workspace.operation?.id,
            error.exitCode
          )
        process.stderr.write(
          'Submission recorded. Inspect swarm.json before preparing the next change.\n'
        )
      }
    }
    return receipt
  }

  // Only for a previous device after coordinator settlement. The owner
  // may read a published direct receipt without confirming or retrying it.
  async recoverPublished() {
    const id = this.state.pending?.id
    if (
      !id ||
      this.mission.screening ||
      this.state.screening ||
      this.state.agent === this.workspace.agent
    )
      throw new Error('Resolve outstanding receipts before removing this VM.')
    const receipt = await this.api.readForRemoval<Receipt & { visible: boolean }>(
      this.path + '/pushes/' + id + '?attempt=' + this.state.id
    )
    if (receipt.state !== 'published' || receipt.visible !== true)
      throw new Error('Resolve outstanding receipts before removing this VM.')
    await this.#accept(receipt)
  }

  async #confirm(nextDraft?: (tip: string) => Promise<void>) {
    const id = this.state.pending!.id!
    const receipt = await this.api
      .request<Receipt>(this.path + '/pushes/' + id + '/confirm', {})
      .catch((error) => {
        if (error instanceof RequestError && error.status === 409 && error.receipt)
          return error.receipt
        throw error
      })
    return this.#accept(receipt, nextDraft)
  }

  async #screened(id: string) {
    try {
      const receipt = await this.api.request<Receipt>(this.path + '/pushes/' + id)
      return this.#accept(receipt)
    } catch (error) {
      if (error instanceof RequestError && error.status === 404 && error.code === 'unknown_push')
        return
      throw error
    }
  }

  // The coordinator serializes settlement with admission and enqueue. After
  // it confirms closure, check the exact receipt again for a racing writer.
  async #settled() {
    const { id, generation } = this.state
    const result = await this.api.request<{ id: string; generation: number; settled: boolean }>(
      this.path + '/attempts/' + id + '/settlement'
    )
    if (
      result?.id !== id ||
      result.generation !== generation ||
      typeof result.settled !== 'boolean'
    )
      throw new Error('Unexpected attempt settlement. Preserve the journal and check the receipt.')
    return result.settled
  }

  #closed(forPush: boolean) {
    const { state } = this
    if (['active', 'screening'].includes(state.outcome)) state.outcome = 'lease_lost'
    this.#retire(state.outcome)
    this.#save()
    if (forPush) throw new Error('Attempt closed before publication. The draft is preserved.')
    return this.#public()
  }

  async #grant() {
    const p = this.state.pending!
    const { generation, attempt, base, tip, key, complete } = p
    p.requesting = true
    this.#save()
    const grant = await this.api.request<Receipt & { ref?: string; ticket?: string }>(
      this.path + '/pushes',
      { generation, attempt, base, tip, key, complete }
    )
    if (!uuid.test(grant.id) || grant.oid !== tip || (p.id && grant.id !== p.id))
      throw new Error('Ticket identity changed. Check the original receipt.')
    p.id = grant.id
    this.#save()
    return grant
  }

  async #history() {
    const { state } = this
    const { outcome, submissions } = await this.api.request<{
      outcome?: string
      submissions: {
        base: string | null
        oid: string
        id: string
        state: string
        reason?: string
      }[]
    }>(this.path + '/pushes?attempt=' + encodeURIComponent(state.id))
    if (outcome) state.outcome = outcome
    if (state.closing && outcome && outcome !== 'screening') state.closing = false
    const last = submissions.findLast((s) => s.id === state.last?.id && s.oid === state.last.oid)
    if (last && last.state !== state.last?.state) state.last = last
    // A parent can be rejected while its child is still uploading. The child
    // cannot be submitted on that base. A concurrent enqueue still requires
    // the exact receipt, even if the previous lookup found no submission.
    let invalidated = false
    for (const row of submissions.toReversed()) {
      if (state.base !== row.oid) continue
      // An earlier request for the same commit may have expired. The newest
      // matching receipt decides whether this base can still be used.
      if (!['rejected', 'expired', 'blocked'].includes(row.state)) break
      if (row.base !== null && !oidPattern.test(row.base))
        throw new Error('Unexpected screening receipt base')
      if (state.pending) {
        const { transfer, tip } = state.pending
        if (submissions.some((s) => s.id === transfer || s.oid === tip))
          throw new Error('Screening changed. Check openswarm status again before retrying.')
        this.#retire('parent_' + row.state)
      }
      invalidated = true
      state.base = row.base
      state.closing = false
      if (state.branch === row.oid) {
        const parent = state.screenedParents?.[row.oid]
        state.branch = parent?.branch ?? null
        state.hypothesis = parent?.hypothesis ?? null
      }
    }
    // History is newest last. Keep only the unpublished chain that could
    // still be rolled back, including waiting children of another proposal.
    if (state.screenedParents) {
      const parents = state.screenedParents
      for (const oid of Object.keys(parents)) {
        const current = submissions.findLast((s) => s.oid === oid)
        if (!current || ['published', 'rejected', 'expired', 'blocked'].includes(current.state))
          delete parents[oid]
      }
      if (!Object.keys(parents).length) delete state.screenedParents
    }
    this.#save()
    const held = submissions.findLast((s) => s.oid === state.base)?.state === 'held'
    return { submissions, invalidated, held }
  }

  async #lease() {
    const { state } = this
    if (state.outcome !== 'active' || !this.mission.guest.workspace) return
    // Resume observes the lease under the coordinator's clock without renewing
    // it. A timeout, pause or mismatched response must never end the local lease.
    try {
      const live = await this.api.request<Attempt>(
        this.path + '/attempts/' + state.id + '/resume',
        {}
      )
      if (live.id !== state.id || live.generation !== state.generation || live.outcome !== 'active')
        throw new Error('Attempt identity changed. Preserve the local draft.')
    } catch (error) {
      if (!(error instanceof RequestError && error.status === 409 && error.code === 'lease_lost'))
        throw error
      state.outcome = 'lease_lost'
      this.#save()
    }
  }

  async reconcile(forPush = false): Promise<unknown> {
    const { state } = this
    const p = state.pending
    if (this.mission.screening && p?.transfer) {
      const receipt = await this.#screened(p.transfer)
      if (receipt) return receipt
    }
    const history = state.screening ? await this.#history() : null
    if (history?.invalidated) {
      if (forPush)
        throw new Error('Screening invalidated the parent. Inspect the draft before correcting it.')
      return { ...this.#public(), submissions: history.submissions }
    }
    if (this.mission.screening && p?.transfer && p.requesting && !p.id && (await this.#settled())) {
      const latest = await this.#screened(p.transfer)
      if (latest) return latest
      return this.#closed(forPush)
    }
    if (p?.reservation && !p.transfer)
      await LfsClient.recover(this.api, this.mission, state, this.file).catch((error) =>
        this.#refused(error)
      )
    if (!this.mission.screening && p) {
      // A server-side grant can exist before its ID reaches the client.
      // Reissue just that idempotent request, never the Git operation.
      if (p.requesting && !p.id) await this.#grant().catch((error) => this.#refused(error))
      if (p.id) {
        const receipt = await this.#confirm()
        if (receipt.retry !== 'push_same_tip') return receipt
        if (receipt.state === 'requested' && (await this.#settled())) {
          const latest = await this.#confirm()
          if (latest.state !== 'requested' || latest.retry !== 'push_same_tip') return latest
          return this.#closed(forPush)
        }
        if (!forPush) return receipt
      }
    }
    if (forPush) {
      if (history?.held) throw new Error('Submission held for review. Check openswarm status.')
      if (state.closing)
        throw new Error('Already submitted for completion. Check openswarm status.')
      return
    }
    if (!p?.requesting && !p?.id) {
      if (!history) await this.#lease()
      // Only a reservation can exist here. The host writes requesting before
      // sending a grant or screening request. Never retire one on expiry alone.
      if (p && ['expired', 'released', 'lease_lost'].includes(state.outcome)) {
        this.#retire(state.outcome)
        this.#save()
        return { ...this.#public(), submissions: history?.submissions }
      }
    }
    if (p?.transfer) {
      const transfer = await this.api.request<TransferStatus>(
        this.path + '/transfers/' + p.transfer
      )
      if (transfer.id !== p.transfer) throw new Error('Unexpected transfer identity')
      return { ...this.#public(), transfer, submissions: history?.submissions }
    }
    return { ...this.#public(), submissions: history?.submissions }
  }

  async squash(git: Git, externalize?: ArtifactClient) {
    const { state } = this
    const tip = await git.head()
    if (tip === state.base || state.pending || state.outcome !== 'active' || state.closing)
      throw new Error('No eligible unpublished experiment')
    const history = await git.run([
      'rev-list',
      '--max-count=33',
      state.base === null ? tip : state.base + '..' + tip,
    ])
    const commits = history.trim().split('\n')
    if (commits.length > 32) throw new Error('Limit experiments to 32 commits')
    for (const commit of commits) {
      if (!oidPattern.test(commit)) throw new Error('Invalid local commit history')
      await this.api.request(this.path + '/unpublished/' + commit)
    }
    if (!externalize) return git.squash(state, tip)
    await externalize.externalize(state, tip)
  }

  async #prepare(git: Git, key?: string, complete = false) {
    const { state } = this
    const tip = await git.head()
    if (state.pending) {
      if ((key && key !== state.pending.key) || (complete && !state.pending.complete))
        throw new Error('Use the original publication key and completion intent')
      if (tip !== state.pending.tip)
        throw new Error('Restore the pending tip before retrying openswarm push')
    }
    const files = await git.preflight(this.mission, state, tip)
    if (state.pending) return files
    const record = JSON.parse(files['swarm.json']) as ResearchRecord
    if (record.metadata !== undefined && !new RecordMetadata(record.metadata).valid)
      throw new Error('Unsafe or oversized metadata')
    if (
      !Array.isArray(record.links) ||
      record.links.length > 16 ||
      record.links.some((link) => !oidPattern.test(link.target))
    )
      throw new Error('Invalid links')
    const sources = sourceIds(state.base, record.links)
    const reviews = sources.length
      ? await this.api.request<{ items: { oid: string; notices: string[] }[] }>(
          this.path + '/reviews?' + sources.map((oid) => 'sources[]=' + oid).join('&')
        )
      : { items: [] }
    for (const source of reviews.items) {
      const warning = source.oid === state.base ? 'Base under review' : 'Cited source under review'
      process.stderr.write(JSON.stringify({ warning, ...source }) + '\n')
    }
    state.pending = {
      attempt: state.id,
      generation: state.generation,
      base: state.base,
      key: key ?? randomUUID(),
      tip,
      complete,
      hypothesis: record.kind === 'hypothesis' ? record.summary : undefined,
    }
    // LFS writes the full reservation before dispatch. Direct publication
    // journals its request in #grant. A failed local probe must leave the
    // worktree editable while no request has been sent.
    return files
  }

  async push(
    git: Git,
    flags: { key?: string; complete?: boolean },
    authorize: () => Promise<void>,
    nextDraft: (tip: string) => Promise<void>
  ) {
    const { state, mission } = this
    if (state.outcome !== 'active' || state.closing) throw new Error('Attempt closed')
    const files = await this.#prepare(git, flags.key, flags.complete)
    const pending = state.pending!
    let release: (() => void) | undefined
    try {
      if (mission.filePolicy && !pending.id)
        await new LfsClient(this.api, git, mission).prepare(state, files)
      // WalGit accepts one incoming pack at a time. Queue only the final
      // send, including server-side promotion, and recheck access after waiting.
      release = await Workspace.reserve(join(this.workspace.directory, 'publish'), 120000)
      await authorize()
      const { tip } = pending
      if (mission.screening) {
        const snapshot = await git.snapshot(mission, tip)
        const { attempt, generation, base, key, complete } = pending
        pending.requesting = true
        this.#save()
        const receipt = await this.api
          .request<Receipt>(this.path + '/pushes', {
            attempt,
            generation,
            base,
            tip,
            key,
            complete,
            snapshot,
          })
          .catch((error) => {
            // Enqueue checks the original key before refusing a duplicate tip.
            // Only this response rules out a screening receipt for our request.
            if (
              error instanceof RequestError &&
              error.status === 409 &&
              error.code === 'reserved'
            ) {
              this.#retire(error.code)
              this.#save()
            }
            throw error
          })
        return this.#accept(receipt, nextDraft)
      }
      const grant = await this.#grant()
      if (!grant.ticket || !grant.ref || !['requested', 'admitted'].includes(grant.state))
        return this.#confirm(nextDraft)
      try {
        await git.push(mission, tip, grant.ref, grant.ticket)
      } catch (error) {
        if (error instanceof AdmissionRefused) {
          pending.refusal = error.message
          this.#save()
        }
        const receipt = await this.#confirm()
        if (receipt.state === 'published') return receipt
        if (receipt.retry === 'correct_draft')
          throw new Error(
            'Git refused this submission (' +
              receipt.error +
              '). Inspect and correct the draft before publishing.'
          )
        throw new Error(
          (error as Error).message + '. Check openswarm status ' + grant.id + ' before retrying.'
        )
      }
      return this.#confirm(nextDraft)
    } catch (error) {
      this.#refused(error)
    } finally {
      release?.()
    }
  }
}
