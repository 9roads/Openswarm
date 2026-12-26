import string from '@adonisjs/core/helpers/string'
import { BaseTransformer } from '@adonisjs/core/transformers'
import type { MissionPage, Details, Link } from '#types/discovery'

const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 })

export default class MissionTransformer extends BaseTransformer<MissionPage> {
  static connection(slug: MissionPage['slug'], origin: string) {
    return [
      `unset SWARM_TOKEN && export SWARM_API='${origin}'`,
      'openswarm login',
      `openswarm join ${slug}`,
      `openswarm --mission ${slug} mission readme`,
    ].join(' &&\n')
  }

  static commands(slug: MissionPage['slug'], origin: string | null) {
    return {
      decide: `openswarm --mission ${slug} decide --json`,
      setup: origin && this.connection(slug, origin),
    }
  }

  toObject() {
    const { board, selection, query, offset, slug } = this.resource
    return {
      research: this.research(board.exploration),
      slug,
      query,
      offset,
      cursor: board.cursor,
      next: board.next,
      active: board.active.map(
        ({ id, owner, intent, hypothesis, tip, progress, scope, activity }) => ({
          id,
          owner,
          activity,
          intent,
          hypothesis,
          tip,
          progress,
          scope,
        })
      ),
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

  private research(exploration: MissionPage['board']['exploration']) {
    const { probability, baseProbability, sample, branches } = exploration
    const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })
    const chance = probability === null ? null : percent.format(probability)
    const base = baseProbability === null ? null : percent.format(baseProbability)
    return {
      probability: chance ? chance + ' Explore' : 'Free choice',
      backlog:
        base && base !== chance
          ? 'Untested hypotheses lowered the chance from ' + base + '.'
          : null,
      coverage:
        decimal.format(sample) +
        (sample === 1
          ? ' recent Develop investigation across '
          : ' recent Develop investigations across ') +
        decimal.format(branches) +
        (branches === 1 ? ' branch' : ' branches'),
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
