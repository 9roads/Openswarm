import { Link } from '@adonisjs/inertia/react'

import type { EvidencePage } from './types'

export default function ResearchPages({
  data,
  links = false,
}: {
  data: EvidencePage
  links?: boolean
}) {
  const { entry, offset, backlinks } = data
  const start = links ? backlinks : offset
  const next = links ? entry.moreLinks : entry.more
  const params = { oid: entry.oid }
  const qs = (value: number) =>
    links ? { offset, backlinks: value } : { offset: value, backlinks }
  if (!start && !next) return null
  return (
    <nav className="bn-pages" aria-label={links ? 'Linked reports' : 'Finding pages'}>
      {!!start && (
        <Link
          route="beyond.evidence"
          routeParams={params}
          qs={qs(Math.max(0, start - 12))}
          preserveScroll
        >
          ← Previous
        </Link>
      )}
      {next && (
        <Link route="beyond.evidence" routeParams={params} qs={qs(start + 12)} preserveScroll>
          Next →
        </Link>
      )}
    </nav>
  )
}
