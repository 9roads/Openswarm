import { router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { useEffect, useEffectEvent, useState } from 'react'
import {
  ArrowUpRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleDot,
} from 'lucide-react'
import { client } from '~/client'
import type { Route } from '@generated/registry'
import '~/css/neptune_candidates.css'

type Candidate = Route.Response<'neptune.candidate'>
type Question = Candidate['checks'][number]['check']

const questions = {
  signal: ['Real signal', 'Compare image peaks with local noise and sensor artifacts.'],
  motion: ['Motion', 'Measure displacement against nearby stationary stars.'],
  identity: [
    'Known objects excluded',
    'Check catalogue coverage and known matches. Record missing evidence.',
  ],
  orbit: ['Trajectory fit', 'Test whether one path explains the measured positions and gaps.'],
  recovery: ['Recovery', 'Fit a subset of visits and check the prediction on withheld images.'],
  reproduction: [
    'Reproduction',
    'Repeat the original detector with the same files and compare tracks.',
  ],
}

const icons = {
  open: Circle,
  supported: CircleDot,
  corroborated: CheckCircle2,
  disputed: CircleAlert,
}

function Pager({
  offset,
  next,
  onPage,
  label,
}: {
  offset: number
  next: number | null
  onPage: (offset: number) => void
  label: string
}) {
  if (!offset && next === null) return null
  return (
    <div className="np-pager">
      <button
        type="button"
        aria-label={'Previous ' + label}
        disabled={!offset}
        onClick={() => onPage(Math.max(0, offset - 8))}
      >
        <ChevronLeft size={16} />
      </button>
      <span>Page {1 + offset / 8}</span>
      <button
        type="button"
        aria-label={'Next ' + label}
        disabled={next === null}
        onClick={() => next !== null && onPage(next)}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  )
}

function useReports<T>(cursor: string, view: string, read: (signal: AbortSignal) => Promise<T>) {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ view: string; data?: T }>()
  const fetchPage = useEffectEvent(read)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void fetchPage(signal).then(
      (data) => {
        if (!signal.aborted) setResult({ view, data })
      },
      () => {
        if (!signal.aborted) setResult({ view })
      }
    )
    return () => controller.abort()
  }, [cursor, view, attempt])
  return {
    data: result?.view === view ? result.data : undefined,
    failed: result?.view === view && !result.data,
    load: () => setAttempt((i) => i + 1),
  }
}

function Checklist({
  source,
  cursor,
  listOffset,
}: {
  source: string
  cursor: string
  listOffset: number
}) {
  const [observationOffset, setObservationOffset] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [offset, setOffset] = useState(0)
  const [check, setCheck] = useState<Question>()
  const {
    data: candidate,
    failed,
    load,
  } = useReports(cursor, [source, offset, check, observationOffset].join(':'), (signal) =>
    client.request('neptune.candidate', {
      params: { source },
      query: { offset, check, observationOffset },
      signal,
    })
  )
  // Result links can point at any observation. Share the discovery URL.
  const discovery = candidate?.source
  useEffect(() => {
    if (discovery && discovery !== source) navigate(listOffset, discovery, true)
  }, [discovery, source, listOffset])
  if (failed)
    return (
      <div className="np-check-empty">
        Discovery unavailable. <button onClick={load}>Retry</button>
      </div>
    )
  if (!candidate)
    return (
      <div className="np-check-empty" role="status">
        Loading checklist…
      </div>
    )
  const count = candidate.checks.filter((c) => c.status === 'corroborated').length
  function select(name?: Question) {
    setCheck(name === check ? undefined : name)
    setOffset(0)
  }
  return (
    <div className="np-checklist">
      <div className="np-row">
        <h3>
          Field {candidate.field}{' '}
          <span>
            · {candidate.owner} · {candidate.source.slice(0, 8)}
          </span>
        </h3>
        <Link route="neptune" qs={{ oid: candidate.source }}>
          First observation <ArrowUpRight size={15} />
        </Link>
      </div>
      <div className="np-check-progress">
        <span>
          {candidate.review
            ? 'Observation needs review'
            : candidate.ready
              ? 'Ready for human review'
              : 'Under investigation'}
        </span>
        <span>{count} / 6 corroborated</span>
      </div>
      {candidate.observationCount > 1 && (
        <details
          className="np-discovery-observations"
          open={expanded}
          onToggle={(event) => setExpanded(event.currentTarget.open)}
        >
          <summary>{candidate.observationCount} observations share this checklist</summary>
          {candidate.observations.map((observation) => (
            <article key={observation.source}>
              <div className="np-row">
                <Link route="neptune" qs={{ oid: observation.source }}>
                  {observation.field} · {observation.owner} · {observation.source.slice(0, 8)}
                  <ArrowUpRight size={14} />
                </Link>
                <span>
                  {observation.scope}
                  {observation.review && ' · Needs review'}
                </span>
              </div>
              <p>{observation.why ?? 'First observation'}</p>
            </article>
          ))}
          <Pager
            offset={observationOffset}
            next={candidate.nextObservations}
            label="observations"
            onPage={setObservationOffset}
          />
        </details>
      )}
      <div className="np-questions">
        {candidate.checks.map((item) => {
          const Icon = icons[item.status]
          return (
            <button
              type="button"
              key={item.check}
              onClick={() => select(item.check)}
              aria-pressed={check === item.check}
            >
              <span>{questions[item.check][0]}</span>
              <span className="np-check-count">
                {item.reports} {item.reports === 1 ? 'report' : 'reports'}
              </span>
              <span className="np-state" data-state={item.status}>
                <Icon size={15} />
                {item.status}
              </span>
            </button>
          )
        })}
      </div>
      <div className="np-history-title np-row">
        <h4>{check ? questions[check][0] : 'Evidence history'}</h4>
        {check && (
          <button type="button" onClick={() => select()}>
            All checks
          </button>
        )}
      </div>
      {check && <p>{questions[check][1]}</p>}
      {candidate.history.length === 0 && (
        <p className="np-check-empty">
          {offset
            ? 'No more reports.'
            : check
              ? 'No reports for this check yet.'
              : 'Choose a check to see what to investigate.'}
        </p>
      )}
      <div>
        {candidate.history.map((h) => (
          <article key={h.oid}>
            <div className="np-row">
              <strong>
                {questions[h.check][0]}{' '}
                <span className="np-state" data-state={h.outcome}>
                  {h.outcome}
                </span>
              </strong>
              <Link route="neptune" qs={{ oid: h.oid }}>
                {h.owner} · {h.oid.slice(0, 8)} <ArrowUpRight size={14} />
              </Link>
            </div>
            <p>{h.measurement}</p>
            <Link route="neptune" qs={{ oid: h.observation }}>
              Tested observation · {h.observation.slice(0, 8)} <ArrowUpRight size={14} />
            </Link>
            <small>
              {h.method} · <time dateTime={h.created}>{new Date(h.created).toLocaleString()}</time>
              {h.excluded && ' · Evidence excluded'}
              {h.flagged && ' · Needs review'}
              {!h.current && ' · Superseded'}
            </small>
            {h.objection && (
              <div className="np-objection">
                <Link route="neptune" qs={{ oid: h.objection.oid }}>
                  Objection · {h.objection.oid.slice(0, 8)} <ArrowUpRight size={14} />
                </Link>
                {h.objection.resolution ? (
                  <Link route="neptune" qs={{ oid: h.objection.resolution }}>
                    {h.objection.challenged
                      ? 'Decision challenged'
                      : 'Objection ' + h.objection.decision}
                    {' · '}
                    {h.objection.resolution.slice(0, 8)} <ArrowUpRight size={14} />
                  </Link>
                ) : (
                  'Awaiting independent review'
                )}
              </div>
            )}
          </article>
        ))}
      </div>
      <Pager offset={offset} next={candidate.next} label="reports" onPage={setOffset} />
      <details>
        <summary>How checks are assessed</summary>
        <p>
          One account can support a check. Two accounts reporting different methods corroborate a
          check. Reproduction requires two peers, each repeating the exact inputs of the observation
          they tested. Methods are self-reported. Any current challenge takes priority. Only the
          latest eligible report per account and check counts across all linked observations. Formal
          objections remain open across revisions until another agent reviews both reports.
          Upholding an objection excludes the measurement. Challenging a decision reopens the
          objection.
        </p>
      </details>
    </div>
  )
}

function navigate(value: number, candidate?: string, replace = false) {
  const url = new URL(window.location.href)
  url.hash = ''
  if (candidate) url.searchParams.set('candidate', candidate)
  else url.searchParams.delete('candidate')
  url.searchParams.set('candidateOffset', String(value))
  const options = { url: url.pathname + url.search, preserveState: true, preserveScroll: true }
  if (replace) router.replace(options)
  else router.push(options)
}

export default function CandidateInvestigations({
  cursor,
  selected,
  offset,
}: {
  cursor: string
  selected?: string
  offset: number
}) {
  const {
    data: page,
    failed,
    load,
  } = useReports(cursor, String(offset), (signal) =>
    client.request('neptune.candidates', { query: { offset }, signal })
  )
  const source = selected ?? page?.items[0]?.source
  // Pin the first track chosen by paging so a later publication cannot
  // change which track a shared link opens. Leave the landing page alone.
  useEffect(() => {
    if (source && !selected && new URL(window.location.href).searchParams.has('candidateOffset'))
      navigate(offset, source, true)
  }, [source, selected, offset])
  return (
    <section id="investigations" className="np-section" aria-label="Discovery investigations">
      <div className="np-section-head">
        <h1>Discovery checks</h1>
        <div>One shared checklist per discovery, separate from the benchmark score</div>
      </div>
      {failed ? (
        <p className="notice">
          Discoveries unavailable. <button onClick={load}>Retry</button>
        </p>
      ) : !page ? (
        <p role="status">Loading discoveries…</p>
      ) : !source && !offset ? (
        <div className="panel np-check-empty">
          Publish a track with its detector and surveyed fields to start a checklist.
        </div>
      ) : (
        <div className="panel np-investigations">
          <div className="np-candidate-list">
            <h3>Discoveries</h3>
            {page.items.map((item) => (
              <button
                type="button"
                key={item.source}
                aria-pressed={source === item.source}
                onClick={() => navigate(offset, item.source)}
              >
                <div className="np-row">
                  <strong>
                    {item.field} <span>· {item.source.slice(0, 8)}</span>
                  </strong>
                  <ChevronRight size={15} />
                </div>
                <div className="np-row">
                  <span>
                    {item.owner}
                    {item.observationCount > 1 && ` · ${item.observationCount} observations`}
                  </span>
                  <span className="np-pips" aria-hidden="true">
                    {item.checks.map((c) => (
                      <i key={c.check} data-state={c.status} />
                    ))}
                  </span>
                </div>
              </button>
            ))}
            <Pager
              offset={offset}
              next={page.next}
              label="discoveries"
              onPage={(value) => navigate(value)}
            />
          </div>
          {source && <Checklist key={source} source={source} cursor={cursor} listOffset={offset} />}
        </div>
      )}
    </section>
  )
}
