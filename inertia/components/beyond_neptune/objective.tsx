import { Link } from '@adonisjs/inertia/react'
import { ArrowRight, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import Filters from './filters'
import Pages from './pages'
import Diagram from './diagram'
import OrbitPlot from './orbit_plot'
import SizePlot from './size_plot'
import type { Candidate, Catalogue, Graphic } from './types'

import EmptyObjective from './empty_objective'
import { names } from './objective_nav'
import Status from './status'
function chartRow(row: Catalogue['rows'][number]): row is Candidate {
  return row.graphic !== null
}
function values(g: Graphic) {
  if (g.kind === 'moving-object')
    return [
      g.nights ? g.nights.formatted + (g.nights.raw === 1 ? ' night' : ' nights') : '',
      g.elements ? g.elements.axisAU.formatted : '',
    ]
  if (g.kind === 'physical-characterization') return [g.property, g.measurement]
  return []
}

function Candidates({
  rows,
  selected,
  choose,
}: {
  rows: Catalogue['pending']
  selected?: string
  choose?: (id: string) => void
}) {
  return (
    <ul className="bn-candidates">
      {rows.map((r) => {
        const g = r.graphic
        const plot =
          g.kind === 'moving-object'
            ? g.elements
            : g.kind === 'physical-characterization' && g.diameter
        const [a, b] = values(g)
        const checks = r.checks
        return (
          <li key={r.oid} data-active={r.oid === selected}>
            {plot && choose && 'body' in g && (
              <button
                type="button"
                aria-label={'Show ' + g.body + ' in diagram'}
                aria-pressed={selected === r.oid}
                onClick={() => choose(r.oid)}
              >
                <svg width="35" height="30" viewBox="-20 -15 40 30" aria-hidden="true">
                  {g.kind === 'moving-object' ? (
                    <g transform="rotate(-25)">
                      <ellipse rx="17" ry="8" fill="none" stroke="currentColor" />
                      <circle cx={12} cy={-5.7} r="3.3" fill="currentColor" />
                    </g>
                  ) : (
                    <circle r="10" stroke="currentColor" fill="none" />
                  )}
                </svg>
              </button>
            )}
            <Link route="beyond.evidence" routeParams={{ oid: r.oid }}>
              <h3>{'body' in g ? g.body : ''}</h3>
              {checks ? (
                <span className="bn-check-count">
                  {checks.label}
                  <span aria-hidden="true">
                    {Array.from({ length: checks.total }, (_, i) => (
                      <i key={i} data-filled={i < checks.passed} />
                    ))}
                  </span>
                </span>
              ) : (
                <span>{a}</span>
              )}
              <span>{b}</span>
              <Status value={r.status} verifiers={r.verifiers} />
              <ArrowRight size={18} aria-hidden="true" />
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

export default function Objective({ data }: { data: Catalogue }) {
  const { objective, totals } = data
  const objects = data.rows.filter(chartRow)
  const pending = data.pending
  const [picked, choose] = useState('')
  if (!objective || !totals) return null
  const research = data.hasResearch && (
    <Link route="beyond.research" qs={{ scope: objective }} className="bn-next">
      View research <ArrowRight size={16} aria-hidden="true" />
    </Link>
  )
  if (!data.offset && !data.rows.length && !pending.length) {
    return (
      <>
        <EmptyObjective objective={objective} planetStatus={totals.planet} />
        {research}
      </>
    )
  }
  const icy = objective === 'icy-bodies'
  const planet = objective === 'planet-nine'
  const plotted = objects.filter(({ graphic: g }) =>
    g.kind === 'moving-object' ? g.elements : g.kind === 'physical-characterization' && g.diameter
  )
  const current = plotted.find((r) => r.oid === picked) ?? plotted[0]
  const investigating = totals.planet === 'Candidate under investigation'
  const planetStatus =
    investigating && objects.length > 1 ? 'Candidates under investigation' : totals.planet
  const count = icy ? totals.icy : totals.dwarf
  return (
    <div className="bn-objective">
      <div className="bn-feature">
        <div>
          <h1>{names[objective]}</h1>
          <div className="bn-result">
            {planet ? planetStatus : count + (count === '1' ? ' candidate' : ' candidates')}
          </div>
          <p>
            {planet
              ? objects.length
                ? 'We’re tracking faint points of light to see if any follow a path predicted for Planet Nine.'
                : 'We’re looking for a distant planet and testing whether its gravity could explain the paths of other worlds.'
              : icy
                ? 'We look for small worlds by tracking faint points of light as they move against the stars.'
                : 'Could gravity have pulled these worlds into a nearly round shape? Size is one clue.'}
          </p>
        </div>
        {current?.graphic.kind === 'physical-characterization' ? (
          <SizePlot {...current.graphic} />
        ) : current ? (
          <OrbitPlot rows={objects} selected={current.oid} choose={choose} />
        ) : (
          <Diagram scope={objective} />
        )}
      </div>
      {(objects.length > 0 || data.offset > 0) && (
        <div className="bn-catalog-head">
          <h2>{planet ? 'Possible sightings' : 'Candidates'}</h2>
          <details className="bn-refine">
            <summary>
              <SlidersHorizontal size={16} /> Filters
            </summary>
            <Filters data={data} />
          </details>
        </div>
      )}
      {!!objects.length && <Candidates rows={objects} selected={current?.oid} choose={choose} />}
      {icy && current && (
        <p className="bn-unit">
          Select an orbit to highlight it. One AU is the distance from Earth to the Sun.
        </p>
      )}
      {!objects.length && data.offset > 0 && (
        <p className="bn-empty">No more results on this page.</p>
      )}
      <Pages data={data} />
      {!!pending.length && (
        <section className="bn-pending">
          <h2>Under investigation</h2>
          <Candidates rows={pending} />
        </section>
      )}
      {research}
    </div>
  )
}
