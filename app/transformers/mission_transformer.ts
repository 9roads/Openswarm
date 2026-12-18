import string from '@adonisjs/core/helpers/string'
import { BaseTransformer } from '@adonisjs/core/transformers'
import type { MissionPage, Details, Link } from '#types/discovery'

const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 })

export default class MissionTransformer extends BaseTransformer<MissionPage> {
  toObject() {
    const { board, selection, query, offset, seed, slug } = this.resource
    return {
      research: this.research(board.research),
      slug,
      seed,
      query,
      offset,
      cursor: board.cursor,
      next: board.next,
      active: board.active.map(({ owner, intent, hypothesis, tip, progress, scope, activity }) => ({
        owner,
        activity,
        intent,
        hypothesis,
        tip,
        progress,
        scope,
      })),
      items: board.items.map(
        ({
          oid,
          kind,
          scope,
          owner,
          summary,
          hypothesis,
          outcome,
          disputed,
          reason,
          needsReview,
        }) => ({
          reason,
          needsReview,
          oid: this.commit(oid),
          kind,
          scope,
          owner,
          summary,
          hypothesis,
          outcome,
          disputed,
        })
      ),
      selection: selection && this.pickSelection(selection),
    }
  }

  private research(research: MissionPage['board']['research']) {
    const { exploration, progress, objectives, resources, evidence } = research
    const { probability, sample, branches } = exploration
    const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
    return {
      objectives: objectives.map(({ scope, label }) => ({
        scope,
        label,
        status: progress.objects.some((o) => o.scopes.includes(scope))
          ? decimal.format(
              progress.objects.filter((o) => o.scopes.includes(scope) && o.verification).length
            ) + ' confirmed'
          : 'Unknown',
      })),
      resources,
      evidence,
      probability: probability === null ? 'Free choice' : percent.format(probability) + ' Explore',
      coverage:
        decimal.format(sample) +
        ' active researchers across ' +
        decimal.format(branches) +
        ' branches',
      partial: Boolean(progress.partial),
      confirmed: progress.confirmed === null ? 'Unknown' : decimal.format(progress.confirmed),
      candidates: progress.candidates === null ? 'Unknown' : decimal.format(progress.candidates),
      objects: progress.objects.map((o) => ({
        id: o.id,
        source: o.source,
        verification: o.verification,
      })),
    }
  }

  private commit(raw: string) {
    return { raw, formatted: raw.slice(0, 8) }
  }

  private score(raw: number | null) {
    return raw === null ? null : { raw, formatted: decimal.format(raw) }
  }

  private edge({ oid, relation, why }: Link) {
    return {
      oid: this.commit(oid),
      relation: {
        raw: relation,
        formatted: relation === 'base' ? 'Git child' : relation + ' · ' + why,
      },
    }
  }

  private pickSelection(s: Details) {
    return {
      oid: this.commit(s.oid),
      metadata: s.metadata ? JSON.stringify(s.metadata, null, 2) : null,
      research: s.research && {
        branch: s.research.branch ? this.commit(s.research.branch) : null,
        checks:
          decimal.format(s.research.checks) +
          (s.research.checks === 1 ? ' independent check' : ' independent checks'),
        tests:
          s.kind === 'hypothesis'
            ? decimal.format(s.research.tests) +
              (s.research.tests === 1 ? ' recorded test' : ' recorded tests')
            : null,
        active: s.research.active.map((b) => ({
          branch: this.commit(b.branch),
          count: decimal.format(b.researchers),
        })),
        more: s.research.more,
        truncated: s.research.truncated,
        object: s.evidence?.object,
        ids: s.evidence?.ids?.join(' · '),
      },
      checkout: s.checkout,
      files: (s.files ?? []).map((file) => ({
        path: file.path,
        sha256: file.sha256,
        command: file.command,
        storage: file.storage === 'lfs' ? 'Git LFS' : 'Git',
        size: {
          raw: file.bytes,
          formatted: string.bytes.format(file.bytes),
          label: decimal.format(file.bytes) + (file.bytes === 1 ? ' byte' : ' bytes'),
        },
      })),
      filesOffset: this.resource.files,
      nextFiles: s.nextFiles ?? null,
      parent: s.parent ? this.commit(s.parent) : null,
      kind: s.kind,
      owner: s.owner,
      summary: s.summary,
      hypothesis: s.hypothesis,
      outcome: s.outcome,
      measured: this.score(s.measured),
      replicationLabel:
        s.replicated +
        (s.replicated === 1 ? ' independent replication' : ' independent replications'),
      peerSummary: [
        s.reports.confirmed + ' confirmed',
        s.reports.partial + ' partial',
        s.reports.failed + ' failed',
      ].join(' · '),
      disputed: s.disputed,
      needsReview: s.needsReview,
      claimedScore: this.score(s.claimedScore),
      dataset: s.dataset,
      checker: s.checker,
      digests: s.digests,
      artifact: s.artifact,
      evidenceDigest: s.evidenceDigest,
      linksOffset: this.resource.links,
      backlinksOffset: this.resource.backlinks,
      nextLinks: s.nextLinks,
      nextBacklinks: s.next,
      links: s.links.map((link) => this.edge(link)),
      backlinks: s.backlinks.map((link) => this.edge(link)),
    }
  }
}
