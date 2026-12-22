import { Link } from '@adonisjs/inertia/react'
import { ArrowLeft } from 'lucide-react'
import Diagram from './diagram'
import { names } from './objective_nav'
import OrbitPlot from './orbit_plot'
import SizePlot from './size_plot'
import Recovery from './recovery'
import Directions from './directions'
import Status from './status'
import type { Entry, Graphic } from './types'

function facts(g: Graphic) {
  switch (g.kind) {
    case 'moving-object':
      return [
        ...(g.nights ? [['Nights observed', g.nights.formatted]] : []),
        ...(g.elements
          ? [
              ['Orbit size', g.elements.axisAU.formatted],
              ['Inclination', g.elements.inclination.formatted],
            ]
          : []),
      ]
    case 'physical-characterization':
      return [
        [g.property, g.measurement],
        ['Uncertainty', g.uncertainty],
        ...(g.equilibrium ? [['Round shape', g.equilibrium]] : []),
      ]
    case 'search-limit':
      return [
        ['Test objects', g.denominator.formatted],
        ['Recovered', g.recovered.formatted],
        ['Unexplained sources', g.survivors],
      ]
    case 'orbital-hypothesis':
      return [['Objects studied', g.size]]
  }
}

export default function Profile({ entry: e }: { entry: Entry }) {
  const d = e.details
  if (!d) return null
  const g = d.graphic
  const physical = g.kind === 'physical-characterization'
  const planetMass = d.conclusion === 'mass' && e.scope === 'planet nine'
  const objective =
    physical && !planetMass
      ? 'dwarf-planets'
      : g.kind === 'moving-object' && d.conclusion !== 'planet nine candidate'
        ? 'icy-bodies'
        : 'planet-nine'
  const others = d.assessments
  const name = 'body' in g ? g.body : d.subject
  const metrics = facts(g)
  const other = others[0]
  if (other?.diameter) metrics.push(['Estimated diameter', other.diameter])
  if (other?.axis) metrics.push(['Orbit size', other.axis])
  return (
    <div className="bn-profile">
      <Link route="beyond.discoveries" qs={{ objective }} className="bn-back">
        <ArrowLeft size={16} /> {names[objective]}
      </Link>
      <div className="bn-feature">
        <div>
          <div className="bn-kicker">
            {d.conclusion === 'dwarf candidate'
              ? 'Possible dwarf planet'
              : planetMass
                ? 'Mass estimate'
                : d.conclusion === 'planet nine candidate'
                  ? 'Planet Nine candidate'
                  : d.category}
          </div>
          <h1>{name}</h1>
          <div className="bn-claim">
            <p>{d.statement}</p>
            <Status value={d.status} verifiers={d.verifiers} />
            {d.status !== 'Supported' && <p className="bn-reason">{d.reason}</p>}
          </div>
        </div>
        {g.kind === 'moving-object' && g.elements ? (
          <OrbitPlot rows={[{ oid: e.oid, graphic: g, status: d.status }]} selected={e.oid} />
        ) : physical && g.diameter ? (
          <SizePlot {...g} />
        ) : g.kind === 'search-limit' ? (
          <Recovery {...g} />
        ) : g.kind === 'orbital-hypothesis' && g.perihelia ? (
          <Directions {...g} />
        ) : (
          <Diagram scope={objective} />
        )}
      </div>
      {!!metrics.length && (
        <dl className="bn-facts">
          {metrics.map(([label, value], i) => (
            <div key={i}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {!!others.length && (
        <nav aria-label="Assessments of this object" className="bn-switch bn-assessments">
          {[{ oid: e.oid, kind: g.kind }, ...others]
            .sort((a, b) => a.kind.localeCompare(b.kind))
            .map((r) => (
              <Link
                key={r.oid}
                route="beyond.evidence"
                routeParams={{ oid: r.oid }}
                aria-current={r.oid === e.oid ? 'page' : undefined}
              >
                {r.kind === 'moving-object' ? 'Orbit' : 'Dwarf planet assessment'}
              </Link>
            ))}
        </nav>
      )}
    </div>
  )
}
