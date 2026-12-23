import { Link } from '@adonisjs/inertia/react'
import { ArrowLeft } from 'lucide-react'
import Diagram from './diagram'
import Directions from './directions'
import OrbitPlot from './orbit_plot'
import Recovery from './recovery'
import SizePlot from './size_plot'
import Standing from './standing'
import { names } from './objective_nav'
import type { EvidencePage, World as Subject } from './types'

function Picture({ world: { graphic: g, objective, standing } }: { world: Subject }) {
  switch (g.kind) {
    case 'moving-object':
      if (!g.elements) break
      return (
        <OrbitPlot
          rows={[{ oid: g.body, graphic: g, settled: standing.state === 'supported' }]}
          selected={g.body}
        />
      )
    case 'physical-characterization':
      if (!g.diameter) break
      return <SizePlot {...g} />
    case 'search-limit':
      return <Recovery {...g} />
    case 'orbital-hypothesis':
      if (!g.perihelia) break
      return <Directions {...g} />
  }
  return <Diagram scope={objective} />
}

export default function World({ data }: { data: EvidencePage & { world: Subject } }) {
  const { world } = data
  return (
    <>
      <Link
        route="beyond.discoveries"
        qs={{ objective: world.objective }}
        className="bn-back"
        aria-label={names[world.objective]}
      >
        <ArrowLeft size={16} aria-hidden="true" /> {names[world.objective]}
      </Link>
      <div className="bn-feature bn-world">
        <div>
          <p className="bn-kind">{world.kind}</p>
          <h1 data-long={world.name.length > 14 || undefined}>{world.name}</h1>
          <p className="bn-lead">{world.statement}</p>
          <div role="status">
            <Standing value={world.standing} />
            {world.standing.reason && <p className="bn-why">{world.standing.reason}</p>}
          </div>
        </div>
        <Picture world={world} />
      </div>
      {!!world.facts.length && (
        <dl className="bn-keyfacts">
          {world.facts.map((fact) => (
            <div key={fact.label}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
              {fact.note && <dd className="bn-note">{fact.note}</dd>}
            </div>
          ))}
        </dl>
      )}
    </>
  )
}
