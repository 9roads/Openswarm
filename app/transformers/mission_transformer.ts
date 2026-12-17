import { BaseTransformer } from '@adonisjs/core/transformers'
import type { MissionPage, Details, Link } from '#types/discovery'

const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 17 })

export default class MissionTransformer extends BaseTransformer<MissionPage> {
  constructor(
    resource: MissionPage,
    private canClaim: boolean
  ) {
    super(resource)
  }

  toObject() {
    const { board, selection, query, offset, seed, slug } = this.resource
    return {
      slug,
      seed,
      canClaim: this.canClaim,
      query,
      offset,
      cursor: board.cursor,
      next: board.next,
      untouched: board.untouched,
      tasks: board.tasks.map(({ id, goal, origin, scope, output, rule, available }) => ({
        id,
        goal,
        origin,
        scope,
        output,
        rule,
        available,
      })),
      active: board.active.map(({ owner, intent, tip }) => ({ owner, intent, tip })),
      items: board.items.map(({ oid, kind, scope, owner, summary, outcome, disputed }) => ({
        oid: this.commit(oid),
        kind,
        scope,
        owner,
        summary,
        outcome,
        disputed,
      })),
      selection: selection && this.pickSelection(selection),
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
      parent: s.parent ? this.commit(s.parent) : null,
      kind: s.kind,
      owner: s.owner,
      summary: s.summary,
      outcome: s.outcome,
      measured: this.score(s.measured),
      replicationLabel:
        s.replicated +
        (s.replicated === 1 ? ' independent replication' : ' independent replications'),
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
