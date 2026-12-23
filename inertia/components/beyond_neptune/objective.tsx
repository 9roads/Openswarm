import { Link } from '@adonisjs/inertia/react'
import { useState } from 'react'
import Filters from './filters'
import Pages from './pages'
import Diagram from './diagram'
import OrbitPlot from './orbit_plot'
import SizePlot from './size_plot'
import Standing from './standing'
import EmptyObjective from './empty_objective'
import { names } from './objective_nav'
import type { Candidate, Catalogue } from './types'

function chartRow(row: Catalogue['rows'][number]): row is Candidate {
  return row.graphic !== null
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
    <ul className="bn-worlds">
      {rows.map((r) => (
        <li key={r.oid} data-active={r.oid === selected}>
          <Link
            route="beyond.evidence"
            routeParams={{ oid: r.oid }}
            onPointerEnter={() => choose?.(r.oid)}
            onFocus={() => choose?.(r.oid)}
          >
            <h3>{'body' in r.graphic ? r.graphic.body : ''}</h3>
            <p>{r.about}</p>
            <Standing value={r.standing} />
          </Link>
        </li>
      ))}
    </ul>
  )
}

export default function Objective({ data }: { data: Catalogue }) {
  const { objective, totals } = data
  const objects = data.rows.filter(chartRow)
  const pending = data.pending
  const [picked, choose] = useState('')
  if (!objective || !totals) return null
  const elsewhere = data.hasResearch && (
    <p className="bn-elsewhere">
      <Link route="beyond.research" qs={{ scope: objective }}>
        View research
      </Link>
      <Link route="beyond.discoveries" qs={{ offset: 0 }}>
        See every claim, including those we ruled out
      </Link>
    </p>
  )
  if (!data.offset && !data.rows.length && !pending.length) {
    return (
      <>
        <EmptyObjective objective={objective} planetStatus={totals.planet} />
        {elsewhere}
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
          <OrbitPlot
            rows={objects.map((r) => ({ ...r, settled: r.status === 'Supported' }))}
            selected={current.oid}
            choose={choose}
          />
        ) : (
          <Diagram scope={objective} />
        )}
      </div>
      {(objects.length > 0 || data.offset > 0) && (
        <h2 className="sr-only">{planet ? 'Possible sightings' : 'Candidates'}</h2>
      )}
      {(data.more || data.offset > 0) && <Filters data={data} />}
      {!!objects.length && <Candidates rows={objects} selected={current?.oid} choose={choose} />}
      {!objects.length && data.offset > 0 && (
        <p className="bn-empty">No more results on this page.</p>
      )}
      <Pages data={data} />
      {!!pending.length && (
        <>
          <h2 className="bn-subhead">Still being checked</h2>
          <Candidates rows={pending} />
        </>
      )}
      {elsewhere}
    </div>
  )
}
