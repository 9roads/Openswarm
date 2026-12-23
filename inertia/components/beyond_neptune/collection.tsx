import ResearchGraph from './research_graph'
import Highlights from './highlights'
import Objective from './objective'
import Standing from './standing'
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
      {discoveries ? (
        <h1>{data.q ? 'Search results' : 'Every claim'}</h1>
      ) : data.board ? (
        <>
          <ResearchGraph data={data.board} />
          <Highlights cards={data.board.highlights} />
          <h2 id="investigations" tabIndex={-1}>
            All investigations
          </h2>
        </>
      ) : (
        <h1>All investigations</h1>
      )}
      <Filters
        data={data}
        key={[objective, data.scope, data.q, discoveries ? data.type : data.kind].join('|')}
      />
      {selected && <h2 className="bn-subtitle">{selected.label}</h2>}
      {data.rows.length ? (
        discoveries ? (
          <ul className="bn-list">
            {data.rows.map((r) => (
              <li key={r.oid}>
                <Link route="beyond.evidence" routeParams={{ oid: r.oid }}>
                  <h3>
                    {r.subject} <ArrowRight size={19} aria-hidden="true" />
                  </h3>
                  <p>{r.statement}</p>
                  <p>
                    <Standing value={r.standing} />
                  </p>
                  {r.standing.reason && <p className="bn-quiet">{r.standing.reason}</p>}
                  <p className="bn-meta">
                    {r.name} · {r.handle} · {r.date}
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
          {discoveries ? 'No discoveries match these filters.' : 'No matching reports yet.'}
        </p>
      )}
      <Pages data={data} />
      {activity && live && <NeptuneActivity activity={activity} live={live} />}
    </>
  )
}
