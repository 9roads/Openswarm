import { Link } from '@adonisjs/inertia/react'

import type { List, View } from './types'

export default function Pages({ data }: { data: List | View<'history'> }) {
  const route =
    data.view === 'history'
      ? 'beyond.history'
      : data.view === 'research'
        ? 'beyond.research'
        : 'beyond.discoveries'
  const size = data.view === 'history' ? 10 : 12
  const filter =
    data.view === 'history'
      ? {}
      : {
          scope: data.scope,
          q: data.q,
          kind: data.view === 'research' ? data.kind : undefined,
          type: data.view === 'discoveries' ? data.type : undefined,
          objective: data.view === 'discoveries' ? data.objective : undefined,
        }
  return (
    <nav className="bn-pages" aria-label="Pagination">
      {data.offset > 0 && (
        <Link route={route} qs={{ ...filter, offset: Math.max(0, data.offset - size) }}>
          ← Newer
        </Link>
      )}
      {data.more && (
        <Link route={route} qs={{ ...filter, offset: data.offset + size }}>
          Older →
        </Link>
      )}
    </nav>
  )
}
