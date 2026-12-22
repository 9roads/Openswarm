import Objective from './objective'
import Verifiers from './verifiers'
import ObjectiveNav from './objective_nav'
import type { BeyondPage } from '~/components/beyond_neptune/types'
import { ArrowRight } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import Reports from './reports'
import NeptuneActivity from '~/components/neptune_activity'
import Pages from './pages'
import Filters from './filters'
import type { List } from './types'

export default function Collection({
  data,
  live,
  activity,
}: {
  data: List
  live?: string
  activity?: BeyondPage['activity']
}) {
  const discoveries = data.view === 'discoveries'
  const objective = discoveries ? data.objective : undefined
  if (discoveries && data.totals) return <Objective data={data} key={objective} />
  const selected = data.objectives.find((o) => o.scope === (objective ?? data.scope))
  return (
    <>
      {discoveries && <ObjectiveNav />}
      <h1>{discoveries ? 'Discoveries' : 'Research board'}</h1>
      <p className="bn-intro">
        {discoveries
          ? 'Explore the checks behind each discovery.'
          : 'Follow the questions, methods, measurements and corrections that researchers share as they work.'}
      </p>
      <Filters
        data={data}
        key={[objective, data.scope, data.q, discoveries ? data.type : ''].join('|')}
      />
      {selected && <h2 className="bn-subtitle">{selected.label}</h2>}
      {data.rows.length ? (
        discoveries ? (
          <ul className="bn-list">
            {data.rows.map((r) => (
              <li key={r.oid}>
                <Link route="beyond.evidence" routeParams={{ oid: r.oid }}>
                  <div className="bn-meta">
                    {r.date} · {r.handle} · {r.category} · <Verifiers count={r.verifiers} />
                  </div>
                  <h3>
                    {r.subject} <ArrowRight size={19} aria-hidden="true" />
                  </h3>
                  <p>{r.statement}</p>
                  <p className="bn-quiet">
                    <strong>{r.status}</strong> · {r.reason}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <Reports rows={data.rows} />
        )
      ) : (
        <p className="bn-empty">
          {discoveries ? 'No matching claims yet.' : 'No matching reports yet.'}{' '}
          {discoveries && (
            <Link route="beyond.research" qs={{ scope: data.scope ?? objective }}>
              View research <ArrowRight size={16} />
            </Link>
          )}
        </p>
      )}
      <Pages data={data} />
      {activity && live && <NeptuneActivity activity={activity} live={live} />}
    </>
  )
}
