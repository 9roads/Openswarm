import { Link } from '@adonisjs/inertia/react'

import type { List, View } from './types'

export default function Pages({
  data,
  pending = false,
}: {
  data: List | View<'history'>
  pending?: boolean
}) {
  const route =
    data.view === 'history'
      ? 'beyond.history'
      : data.view === 'research'
        ? 'beyond.research'
        : 'beyond.discoveries'
  const size = data.view === 'history' ? 10 : 12
  const waiting = pending && data.view === 'discoveries'
  const offset = waiting ? data.pendingOffset : data.offset
  const more = waiting ? data.morePending : data.more
  if (!offset && !more) return null
  const filter =
    data.view === 'history'
      ? {}
      : {
          scope: data.scope,
          q: data.q,
          reportType: data.view === 'research' ? data.reportType : undefined,
          type: data.view === 'discoveries' ? data.type : undefined,
          objective: data.view === 'discoveries' ? data.objective : undefined,
        }
  function query(next: number) {
    if (data.view !== 'discoveries') return { ...filter, offset: next }
    return {
      ...filter,
      offset: waiting ? data.offset || undefined : next,
      pendingOffset: waiting ? next : data.pendingOffset || undefined,
    }
  }
  return (
    <nav className="bn-pages" aria-label={waiting ? 'Pending candidates' : 'Pagination'}>
      {offset > 0 && (
        <Link route={route} qs={query(Math.max(0, offset - size))} preserveScroll={waiting}>
          ← Newer
        </Link>
      )}
      {more && (
        <Link route={route} qs={query(offset + size)} preserveScroll={waiting}>
          Older →
        </Link>
      )}
    </nav>
  )
}
