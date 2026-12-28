import { useState } from 'react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import ResultList from '~/components/result_list'
import Evidence from '~/components/evidence'
import Opportunities from '~/components/opportunities'

type Field = Data.Tracklet['field']
type Props = InertiaProps<{ data: Data.Mission; tracklet: Data.Tracklet }>

function Trajectory({ field, ids, scope }: { field: Field; ids: string[]; scope: string }) {
  const [frame, setFrame] = useState(3)
  const [overlay, setOverlay] = useState(true)
  const entries = Object.entries(field)
  const values = Object.values(field)
  const xs = values.map((d) => d.x)
  const ys = values.map((d) => d.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const x = (n: number) => 58 + ((n - minX) * 482) / (maxX - minX || 1)
  const y = (n: number) => 230 - ((n - minY) * 185) / (maxY - minY || 1)
  const chosen = ids.map((id) => field[id]).filter(Boolean)
  const expected =
    chosen.length === 4
      ? { x: 2 * chosen[2].x - chosen[1].x, y: 2 * chosen[2].y - chosen[1].y }
      : null
  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 p-5">
        <h2 className="section-title">
          Trajectory{' '}
          <small className="ml-1 font-mono text-xs font-normal text-slate-400">{scope}</small>
        </h2>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-300">
          <input
            className="accent-teal-300"
            type="checkbox"
            checked={overlay}
            onChange={(event) => setOverlay(event.target.checked)}
          />
          Overlay
        </label>
      </div>
      <svg
        viewBox="0 0 600 272"
        role="img"
        aria-label={`Frame ${frame}. Selected detections ${ids.join(', ')}`}
        className="block w-full bg-slate-950/75 font-mono"
      >
        <defs>
          <pattern id="grid" width="36" height="36" patternUnits="userSpaceOnUse">
            <path d="M36 0H0V36" className="stroke-slate-800" fill="none" />
          </pattern>
        </defs>
        <rect width="600" height="272" fill="url(#grid)" />
        {Array.from({ length: 110 }, (_, i) => (
          <circle
            key={i}
            cx={(i * 137.1) % 600}
            cy={(i * i * 23.2) % 272}
            r={i % 4 === 0 ? 1.1 : 0.6}
            fill="currentColor"
            opacity={0.1 + (i % 6) / 20}
          />
        ))}
        {overlay && expected && (
          <line
            x1={x(chosen[0].x)}
            y1={y(chosen[0].y)}
            x2={x(expected.x)}
            y2={y(expected.y)}
            strokeDasharray="6 6"
            className="stroke-slate-300"
            strokeWidth="2"
          />
        )}
        {overlay && (
          <polyline
            points={chosen
              .filter((p) => p.frame <= frame)
              .map((p) => x(p.x) + ',' + y(p.y))
              .join(' ')}
            className="stroke-teal-300"
            strokeWidth="2.5"
            fill="none"
          />
        )}
        {entries.map(([id, p]) => {
          const used = ids.includes(id)
          const current = p.frame === frame
          const lit = used && p.frame <= frame
          return (
            <g
              transform={`translate(${x(p.x)},${y(p.y)})`}
              key={id}
              opacity={current || overlay ? 1 : 0.1}
              className={lit ? 'text-teal-300' : 'text-slate-400'}
            >
              <title>{p.label}</title>
              {current && <circle r="19" fill="currentColor" opacity=".11" />}
              <circle
                r={current ? 13 : 9}
                fill="none"
                stroke="currentColor"
                strokeDasharray={used ? '' : '3 3'}
              />
              <circle r={used ? 5 : 3.5} fill="currentColor" />
              <text
                y={p.y === maxY ? 31 : -22}
                fontSize="16"
                textAnchor="middle"
                fill="currentColor"
              >
                {id}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="space-y-4 p-5">
        <div className="flex items-center gap-4">
          <label htmlFor="frame" className="font-mono text-sm text-teal-300">
            Frame {frame}
          </label>
          <input
            id="frame"
            className="min-w-0 flex-1 cursor-pointer accent-teal-300"
            type="range"
            min="0"
            max="3"
            value={frame}
            onChange={(e) => setFrame(Number(e.target.value))}
          />
          <span className="font-mono text-xs text-slate-400">03</span>
        </div>
        <div className="flex flex-wrap gap-2 font-mono text-xs" aria-live="polite">
          {entries
            .filter(([, p]) => p.frame === frame)
            .map(([id, p]) => (
              <span key={id} className={ids.includes(id) ? 'success' : 'muted'}>
                {p.label}
              </span>
            ))}
        </div>
      </div>
    </section>
  )
}

export default function Tracklets({
  data,
  tracklet: { field, total, coverage, scope, ids, residuals },
}: Props) {
  const board = { data, route: 'tracklets' } as const
  return (
    <>
      <div className="mb-7 flex flex-wrap items-end justify-between gap-5">
        <div>
          <p className="eyebrow">01 / Synthetic astronomy</p>
          <h1 className="page-title">Tracklets</h1>
          <p className="max-w-xl text-sm leading-6 text-slate-400">
            Find a detection in each frame with zero second differences on both axes. This synthetic
            exercise makes no claim about a real planet.
          </p>
        </div>
        <dl className="flex divide-x divide-slate-800">
          <div className="pr-6">
            <dt>Unique tracks</dt>
            <dd>{total}</dd>
          </div>
          <div className="pl-6">
            <dt>Replicated</dt>
            <dd>{coverage}</dd>
          </div>
        </dl>
      </div>
      <div className="research-grid">
        <ResultList {...board} />
        <div className="min-w-0 space-y-5">
          <Trajectory key={data.selection?.oid.raw} field={field} ids={ids} scope={scope} />
          <Evidence {...board}>
            {residuals && (
              <div className="my-5 grid gap-2 text-sm sm:grid-cols-2">
                {residuals.map(({ label, value }) => (
                  <div key={label} className="rounded-lg bg-slate-950 p-3 font-mono text-slate-300">
                    {label} <span className="float-right text-teal-300">{value}</span>
                  </div>
                ))}
              </div>
            )}
          </Evidence>
        </div>
        <Opportunities {...board} />
      </div>
    </>
  )
}
