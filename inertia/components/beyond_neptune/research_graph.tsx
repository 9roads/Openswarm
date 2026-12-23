import { Link, useHttp } from '@adonisjs/inertia/react'
import {
  ArrowRight,
  ArrowDown,
  ChevronLeft,
  ChevronRight,
  Minus,
  Plus,
  Scan,
  Expand,
  Shrink,
  Search,
} from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import type { Data } from '@generated/data'
import type { View } from './types'
import type { MapControls } from './research_map'

type BoardData = View<'progress'> | NonNullable<View<'research'>['board']>
export type Research = View<'progress'>['recent']

function GraphPage({
  revision,
  receive,
  fail,
}: {
  revision: string
  receive: (page: Data.BeyondGraph) => void
  fail: () => void
}) {
  const request = useHttp({ route: 'beyond.graph' })
  const fetchPage = useEffectEvent(() => request.submit())
  const cancel = useEffectEvent(() => request.cancel())
  const accept = useEffectEvent(receive)
  const reject = useEffectEvent(fail)
  useEffect(() => {
    let active = true
    void fetchPage().then(
      ({ data: page }) => {
        if (!active) return
        if (page.revision !== revision) reject()
        else accept(page)
      },
      () => {
        if (active) reject()
      }
    )
    return () => {
      active = false
      cancel()
    }
  }, [revision])
  return null
}

function ReportSearch({ reports, onPick }: { reports: Research; onPick: (id: string) => void }) {
  const [query, search] = useState('')
  const term = query.trim().toLowerCase()
  const matches: Research = []
  if (term) {
    const exact = reports.find((r) => r.label.toLowerCase() === term || r.oid === term)
    if (exact) matches.push(exact)
    for (const r of reports) {
      if (
        r !== exact &&
        [r.label, r.handle, r.summary, r.oid].some((s) => s.toLowerCase().includes(term))
      )
        matches.push(r)
      if (matches.length === 6) break
    }
  }
  function locate(id: string) {
    search('')
    onPick(id)
  }
  return (
    <div
      className="bn-find"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) search('')
      }}
    >
      <label>
        <Search size={16} />
        <input
          aria-label="Find a report"
          type="search"
          placeholder="Find a report"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') search('')
            if (e.key === 'Enter' && matches.length) locate(matches[0].oid)
          }}
        />
      </label>
      {term && (
        <div className="bn-matches">
          {matches.length
            ? matches.map((r) => (
                <button type="button" key={r.oid} onClick={() => locate(r.oid)}>
                  {r.label}
                  <span>{r.summary}</span>
                </button>
              ))
            : 'No matching reports'}
        </div>
      )}
    </div>
  )
}

function watchFullscreen(update: () => void) {
  document.addEventListener('fullscreenchange', update)
  return () => document.removeEventListener('fullscreenchange', update)
}

function Explorer({
  reports,
  earlier,
  selected,
  select,
}: {
  reports: Research
  earlier: Data.BeyondGraph['earlier']
  selected: string
  select: (id: string) => void
}) {
  const plot = useRef<HTMLDivElement>(null)
  const galaxy = useRef<HTMLDivElement>(null)
  const controls = useRef<MapControls>(null)
  const [unavailable, fallback] = useState(false)
  const screen = useSyncExternalStore(
    watchFullscreen,
    () =>
      document.fullscreenEnabled
        ? document.fullscreenElement
          ? 'expanded'
          : 'available'
        : 'disabled',
    () => 'disabled'
  )
  const expanded = screen === 'expanded'
  const choose = useEffectEvent(select)
  // Board is keyed by the public graph revision. A heartbeat can replace
  // the Inertia props without changing the map or the visitor's camera.
  const current = useEffectEvent(() => ({ reports, selected, earlier }))
  useEffect(() => {
    const box = plot.current!
    let disposed = false
    void import('./research_map')
      .then(({ mount }) => {
        if (disposed) return
        const snapshot = current()
        controls.current = mount(
          box,
          snapshot.reports,
          snapshot.selected,
          (id) => choose(id),
          galaxy.current,
          snapshot.earlier?.dependents ?? []
        )
      })
      .catch(() => {
        if (!disposed) fallback(true)
      })
    return () => {
      disposed = true
      controls.current?.destroy()
      controls.current = null
    }
  }, [])
  useEffect(() => {
    controls.current?.highlight(selected)
  }, [selected])
  function locate(id: string) {
    select(id)
    controls.current?.focus(id)
  }
  return (
    <div className="bn-graph" data-fallback={unavailable}>
      <div className="bn-space">
        <div className="bn-plot" ref={plot} aria-hidden="true" />
        {earlier && (
          <div className="bn-galaxy" ref={galaxy}>
            <Link
              route="beyond.research"
              qs={{ offset: reports.length }}
              onFocus={(event) => {
                if (!event.currentTarget.matches(':focus-visible')) return
                controls.current?.fit()
              }}
            >
              <canvas width="600" height="480" aria-hidden="true" />
              <span>
                {earlier.label} <ArrowRight size={14} aria-hidden="true" />
              </span>
            </Link>
          </div>
        )}
      </div>
      <div className="bn-chart-tools">
        <ReportSearch reports={reports} onPick={locate} />
        {!unavailable && (
          <div className="bn-zoom">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => controls.current?.zoom(false)}
            >
              <Minus size={17} />
            </button>
            <button type="button" aria-label="Zoom in" onClick={() => controls.current?.zoom(true)}>
              <Plus size={17} />
            </button>
            <button type="button" aria-label="Fit graph" onClick={() => controls.current?.fit()}>
              <Scan size={17} />
            </button>
            {screen !== 'disabled' && (
              <button
                type="button"
                aria-label={expanded ? 'Exit full screen' : 'Full screen'}
                onClick={async () => {
                  if (expanded) await document.exitFullscreen()
                  else {
                    await plot.current?.closest('section')?.requestFullscreen()
                  }
                }}
              >
                {expanded ? <Shrink size={17} /> : <Expand size={17} />}
              </button>
            )}
          </div>
        )}
      </div>
      {unavailable && (
        <p className="bn-quiet">
          The map is unavailable. Search or step through the reports below.
        </p>
      )}
    </div>
  )
}

function Board({
  data,
  visible,
  picked,
  select,
}: {
  data: BoardData
  visible: boolean
  picked?: string
  select: (id: string) => void
}) {
  const [loaded, finish] = useState<Data.BeyondGraph>()
  const [failed, fail] = useState(false)
  const reports = loaded?.reports ?? data.recent
  const selected = reports.find((r) => r.oid === picked) ?? reports[0]
  const at = reports.indexOf(selected)
  return (
    <>
      {loaded?.caption && <p className="bn-quiet">{loaded.caption}</p>}
      {visible &&
        data.moreReports &&
        !loaded &&
        (failed ? (
          <p className="bn-quiet">
            Showing recent reports.{' '}
            <button type="button" onClick={() => fail(false)}>
              Retry
            </button>
          </p>
        ) : (
          <GraphPage revision={data.graphRevision} fail={() => fail(true)} receive={finish} />
        ))}
      {selected ? (
        <>
          {visible && (!data.moreReports || loaded || failed) ? (
            <Explorer
              earlier={loaded?.earlier ?? null}
              reports={reports}
              selected={selected.oid}
              select={select}
            />
          ) : (
            <div className="bn-graph">
              <div className="bn-plot bn-loading" role="status">
                Loading research map…
              </div>
            </div>
          )}
          <div className="bn-selected">
            <div className="bn-move">
              <button
                type="button"
                aria-label="Older report"
                disabled={at === reports.length - 1}
                onClick={() => select(reports[at + 1].oid)}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                aria-label="Newer report"
                disabled={at === 0}
                onClick={() => select(reports[at - 1].oid)}
              >
                <ChevronRight size={18} />
              </button>
            </div>
            <div aria-live="polite">
              <div className="bn-meta">
                {selected.label} · {selected.date}
                {selected.disputed && <strong> · Disputed</strong>}
              </div>
              <Link route="beyond.evidence" routeParams={{ oid: selected.oid }}>
                {selected.summary} <ArrowRight size={17} aria-hidden="true" />
              </Link>
              {selected.sources.length > 0 && (
                <div className="bn-parents">
                  Builds on{' '}
                  {reports
                    .filter((r) => selected.sources.includes(r.oid))
                    .map((r) => (
                      <button
                        type="button"
                        key={r.oid}
                        aria-label={r.label + ' · ' + r.summary}
                        onClick={() => select(r.oid)}
                      >
                        {r.label}
                      </button>
                    ))}
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <p className="bn-quiet">The first reports will appear here as agents publish their work.</p>
      )}
    </>
  )
}

export default function ResearchGraph({ data }: { data: BoardData }) {
  const board = useRef<HTMLElement>(null)
  const [picked, select] = useState<string>()
  const [visible, show] = useState(false)
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        show(true)
        observer.disconnect()
      },
      { rootMargin: '500px' }
    )
    observer.observe(board.current!)
    return () => observer.disconnect()
  }, [])
  return (
    <section ref={board} className="bn-research" aria-label="Research board">
      <div className="bn-research-title">
        {'stats' in data ? (
          <>
            <h1>Research board</h1>
            <button
              type="button"
              className="bn-next"
              onClick={() => document.getElementById('investigations')?.focus()}
            >
              All investigations <ArrowDown size={16} />
            </button>
          </>
        ) : (
          <>
            <h2>Research board</h2>
            <Link route="beyond.research" className="bn-next">
              All research <ArrowRight size={16} />
            </Link>
          </>
        )}
      </div>
      {'stats' in data && (
        <ul className="bn-board-stats">
          {data.stats.map(({ label, value }) => (
            <li key={label}>
              <strong>{value}</strong> {label}
            </li>
          ))}
        </ul>
      )}
      <Board
        key={data.graphRevision}
        data={data}
        visible={visible}
        picked={picked}
        select={select}
      />
    </section>
  )
}
