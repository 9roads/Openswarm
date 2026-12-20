import '~/css/neptune_atlas.css'
import { Link, useHttp } from '@adonisjs/inertia/react'
import { useEffect, useEffectEvent, useState } from 'react'
import { ArrowUpRight, Check, ChevronDown, Info } from 'lucide-react'
import FieldViewer from '~/components/field_viewer'

type Props = {
  initialTrack?: string
  cursor: string
  objects: { id: string; field: string; source: string; verification: string | null }[]
}

const steps = new Map([
  ['ArrowUp', -8],
  ['ArrowDown', 8],
  ['ArrowLeft', -1],
  ['ArrowRight', 1],
])

export default function SkySurvey({ cursor, objects, initialTrack }: Props) {
  const request = useHttp({ route: 'neptune.sky' })
  const [selectedField, setField] = useState<string>()
  const [filter, setFilter] = useState('')
  const [failed, setFailed] = useState(false)
  const load = () => {
    void request.submit().then(
      () => setFailed(false),
      () => setFailed(true)
    )
  }
  const refresh = useEffectEvent(load)
  useEffect(() => refresh(), [cursor])
  const sky = request.response
  const ready = Boolean(sky)
  useEffect(() => {
    if (!ready || !initialTrack || !window.matchMedia('(max-width: 740px)').matches) return
    document.getElementById('field-viewer')?.scrollIntoView()
  }, [initialTrack, ready])
  if (failed)
    return (
      <p className="notice">
        Sky directory unavailable.{' '}
        <button onClick={load} disabled={request.processing}>
          Retry
        </button>
      </p>
    )
  if (!sky)
    return (
      <p role="status" className="np-loading">
        Loading the sky map…
      </p>
    )

  const field = selectedField ?? objects.find((o) => o.id === initialTrack)?.field ?? 'T01'
  const owners = Array.from(new Set(sky.reports.map((r) => r.owner))).sort()
  const versions = Array.from(new Set(sky.reports.map((r) => r.method))).sort()
  const selected = owners.includes(filter) || versions.includes(filter) ? filter : ''
  const reports = sky.reports.filter(
    (r) => !selected || r.owner === selected || r.method === selected
  )
  const coverage = new Map<string, Set<string>>()
  for (const report of reports) {
    for (const id of report.fields) {
      const methods = coverage.get(id) ?? new Set<string>()
      methods.add(report.method)
      coverage.set(id, methods)
    }
  }
  const revisited = Array.from(coverage.values()).filter((methods) => methods.size > 1).length
  const entries = reports.filter((r) => r.fields.includes(field))
  const training = sky.training.includes(field)
  const tracks = sky.tracks.filter(
    (track) =>
      track.field === field &&
      objects.some((o) => o.id === track.id && o.verification === track.verification)
  )
  const observed = sky.inventory.filter((f) => coverage.has(f.id))
  const unique = new Set(observed.flatMap((f) => f.exposures))
  const answers = sky.answers.filter((a) => a.field === field)
  return (
    <section aria-label="Survey atlas" className="np-atlas">
      <div className="np-map panel">
        <div className="np-tool-head">
          <h2>Sky coverage</h2>
          <div className="np-map-count">
            <span>
              {coverage.size} / {sky.fields.length} reported
            </span>
            <details>
              <summary aria-label="About coverage">
                <Info size={15} />
              </summary>
              <p>
                {revisited} {revisited === 1 ? 'field' : 'fields'} reported with multiple project
                versions. Coverage comes from researchers’ reports. Simulation confirmation requires
                a catalogue match and a peer repeat. Review each track’s evidence under Candidate
                checks.
              </p>
            </details>
          </div>
        </div>
        {sky.reports.length > 0 && (
          <label className="np-filter">
            <select
              aria-label="Show coverage by"
              value={selected}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="">All researchers and projects</option>
              <optgroup label="Researcher">
                {owners.map((owner) => (
                  <option key={owner} value={owner}>
                    {owner}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Project SHA-256">
                {versions.map((sha) => (
                  <option key={sha} value={sha}>
                    {sha.slice(0, 12)}
                  </option>
                ))}
              </optgroup>
            </select>
            <ChevronDown size={16} />
          </label>
        )}
        <div className="np-matrix" role="group" aria-label="Survey fields">
          <span />
          {sky.fields.slice(0, 8).map((id, i) => (
            <span key={id}>{i + 1}</span>
          ))}
          {sky.fields.map((id, i) => {
            const methods = coverage.get(id)?.size ?? 0
            const lead = sky.leads.includes(id)
            const detections = objects.filter((o) => o.field === id)
            const confirmed = detections.filter((o) => o.verification).length
            const pending = detections.length - confirmed
            const region = sky.inventory.find((f) => f.id === id)!
            const label =
              id +
              ' · ' +
              methods +
              (methods === 1 ? ' project' : ' projects') +
              (lead ? ' · lead' : '') +
              (confirmed ? ' · ' + confirmed + ' confirmed' : '') +
              (pending ? ' · ' + pending + (pending === 1 ? ' candidate' : ' candidates') : '')
            return [
              i % 8 === 0 && <span key={id + '-row'}>{id[0]}</span>,
              <button
                key={id}
                type="button"
                aria-label={label}
                title={
                  label +
                  ' · ' +
                  region.archive +
                  ' · ' +
                  region.usable +
                  ' of ' +
                  region.listed +
                  ' visits with pixels'
                }
                aria-pressed={field === id}
                data-coverage={Math.min(methods, 2)}
                tabIndex={field === id || (training && i === 0) ? 0 : -1}
                onKeyDown={(event) => {
                  const step = steps.get(event.key)
                  if (!step) return
                  event.preventDefault()
                  const next = i + step
                  if (
                    !sky.fields[next] ||
                    (step === 1 && i % 8 === 7) ||
                    (step === -1 && i % 8 === 0)
                  )
                    return
                  event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
                  setField(sky.fields[next])
                }}
                onClick={() => {
                  setField(id)
                  if (window.matchMedia('(max-width: 740px)').matches) {
                    requestAnimationFrame(() =>
                      document.getElementById('field-viewer')?.scrollIntoView()
                    )
                  }
                }}
              >
                {confirmed && pending ? (
                  <span className="np-mixed">
                    <Check size={9} />
                  </span>
                ) : confirmed ? (
                  <Check size={13} />
                ) : detections.length ? (
                  <i className="np-candidate" />
                ) : lead ? (
                  <i className="np-lead" />
                ) : null}
              </button>,
            ]
          })}
        </div>
        <div className="np-legend">
          <span>
            <i className="np-lead" />
            Lead
          </span>
          <span>
            <i className="np-candidate" />
            Candidate
          </span>
          <span>
            <Check size={13} />
            Confirmed
          </span>
          <span>
            <i data-coverage="1" />1 project
          </span>
          <span>
            <i data-coverage="2" />
            2+ projects
          </span>
        </div>
        <div className="np-archive-summary">
          <span>DECam · A–F</span>
          <span>Pan-STARRS · G–H</span>
          <p>
            {unique.size} distinct exposures in reported fields. Overlapping regions share visits.
          </p>
        </div>
        {sky.partial && (
          <p className="notice">
            Showing the latest 512 eligible reports. Coverage may be incomplete.
          </p>
        )}
      </div>
      <FieldViewer
        key={field}
        field={field}
        tracks={tracks}
        initialTrack={initialTrack}
        answers={answers}
        training={training}
      >
        <div>
          <h3>Practice fields</h3>
          <div role="group" aria-label="Practice fields" className="np-practice">
            {sky.training.map((id) => (
              <button
                type="button"
                key={id}
                aria-pressed={field === id}
                onClick={() => setField(id)}
              >
                {id}
              </button>
            ))}
          </div>
          <p>
            {training
              ? answers.length
                ? 'Test your method on labelled tracks, then choose a field on the map.'
                : field === 'T02'
                  ? 'C009 · Inspect the published DECam measurement.'
                  : 'Control field without an injected mover.'
              : entries.length
                ? 'Reported passes with published code'
                : 'No matching search reports for this field.'}
          </p>
          {objects
            .filter((o) => o.field === field)
            .map(({ id, source, verification }) => (
              <p key={id}>
                <Link
                  route="neptune"
                  qs={{ candidate: source }}
                  className="np-track-check"
                  aria-label={'Investigate ' + id}
                >
                  <span>
                    {id} · {verification ? 'Confirmed' : 'Awaiting verification'}
                  </span>
                  <ArrowUpRight size={14} />
                </Link>
              </p>
            ))}
          {entries.length > 0 && (
            <ul className="np-entries">
              {entries.map(({ oid, method, owner }) => (
                <li key={oid}>
                  <Link route="neptune" qs={{ oid }}>
                    {owner} · <span>{method.slice(0, 8)}</span> <ArrowUpRight size={14} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      </FieldViewer>
    </section>
  )
}
