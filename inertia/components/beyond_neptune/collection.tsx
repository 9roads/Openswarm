import Board from './board'
import Highlights from './highlights'
import ResearchGraph from './research_graph'
import Objective from './objective'
import Standing from './standing'
import type { BeyondPage } from '~/components/beyond_neptune/types'
import { ArrowRight } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import Reports from './reports'
import Pages from './pages'
import Filters from './filters'
import { names } from './goals'
import type { List } from './types'

export default function Collection({
  data,
  activity,
}: {
  data: List
  activity?: BeyondPage['activity']
}) {
  const discoveries = data.view === 'discoveries'
  const objective = discoveries ? data.objective : undefined
  if (discoveries && data.goal) return <Objective data={data} key={objective} />
  const selected = objective ?? data.scope
  const research = discoveries ? null : data
  const board = activity && research?.board
  return (
    <>
      {board ? (
        <>
          <Board
            objective={board.objective}
            activity={activity}
            finished={research.rows}
            more={research.more}
          />
          <Highlights cards={board.highlights} />
          <ResearchGraph data={board} />
          <h2 id="investigations">Look something up</h2>
        </>
      ) : (
        <h1>{!discoveries ? 'All investigations' : data.q ? 'Search results' : 'Every claim'}</h1>
      )}
      <Filters
        data={data}
        key={[objective, data.scope, data.q, discoveries ? data.type : data.reportType].join('|')}
      />
      {!board && selected && <h2 className="bn-subtitle">{names[selected]}</h2>}
      {board ? null : data.rows.length ? (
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
      {!board && <Pages data={data} />}
    </>
  )
}
