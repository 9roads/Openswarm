import Cutout from './cutout'
import OrbitPlot from './orbit_plot'
import type { EvidencePage, World } from './types'

type Seen = NonNullable<World['sightings']>
type Night = Seen['nights'][number]

const marks = [
  ['detection', 'Seen'],
  ['test', 'Kept back, to test the prediction'],
  ['prediction', 'Predicted'],
  ['upper-limit', 'Looked, saw nothing'],
  ['unusable', 'Image not usable'],
] as const

function mark(night: Night) {
  return night.test && night.kind === 'detection' ? 'test' : night.kind
}

const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
const dayMs = 86400000

// Label at most six starts of a month or a year between the first and last night.
function ticks(start: number, end: number) {
  const from = new Date(start)
  const months = (end - start) / dayMs / 30.4
  const step = [1, 2, 3, 6, 12, 24, 60, 120, 240, 600].find((n) => months / n <= 6) ?? 1200
  const found = []
  for (let i = 1; i <= months + 1; i++) {
    const at = Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1)
    const date = new Date(at)
    const index = date.getUTCFullYear() * 12 + date.getUTCMonth()
    if (at >= end || index % step) continue
    const january = date.getUTCMonth() === 0
    found.push({ at, label: january ? String(date.getUTCFullYear()) : month.format(date) })
  }
  return found
}

function Nights({ nights }: { nights: Night[] }) {
  if (nights.length < 2) return null
  const times = nights.map((n) => Date.parse(n.date))
  const start = times[0]
  const end = times.at(-1)!
  const left = (time: number) => ((time - start) / (end - start)) * 100 + '%'
  const kinds = marks.filter(([kind]) => nights.some((n) => mark(n) === kind))
  return (
    <figure className="bn-nights">
      <div
        role="img"
        aria-label={`${nights.length} nights between ${nights[0].label} and ${nights.at(-1)!.label}`}
      >
        <div>
          {ticks(start, end).map((t) => (
            <span className="bn-tick" key={t.at} style={{ left: left(t.at) }}>
              {t.label}
            </span>
          ))}
          {nights.map((n, i) => (
            <i
              key={n.date}
              className="bn-night"
              data-kind={mark(n)}
              title={n.label}
              style={{ left: left(times[i]) }}
            />
          ))}
        </div>
      </div>
      <figcaption>
        <span>{nights[0].label}</span>
        <span className="bn-key">
          {kinds.map(([kind, label]) => (
            <span key={kind}>
              <i className="bn-night" data-kind={kind} /> {label}
            </span>
          ))}
        </span>
        <span>{nights.at(-1)!.label}</span>
      </figcaption>
    </figure>
  )
}

type Spot = [x: number, y: number]

// Put a date beside its dot, on the side with the most room.
function beside([x, y]: Spot, dots: Spot[]) {
  const sides = [
    { dx: 0, dy: -20, anchor: 'middle' as const, center: 0 },
    { dx: 0, dy: 32, anchor: 'middle' as const, center: 0 },
    { dx: -18, dy: 5, anchor: 'end' as const, center: -48 },
    { dx: 18, dy: 5, anchor: 'start' as const, center: 48 },
  ]
  const room = (side: (typeof sides)[number]) =>
    Math.min(
      ...dots
        .filter((dot) => dot[0] !== x || dot[1] !== y)
        // Text is wide and low, so a dot above or below it is less in the way.
        .map((dot) => Math.hypot((dot[0] - x - side.dx - side.center) / 2.5, dot[1] - y - side.dy))
    )
  const { dx, dy, anchor } = sides.reduce((best, side) => (room(side) > room(best) ? side : best))
  return { x: x + dx, y: y + dy, textAnchor: anchor }
}

function Track({ points, scale }: NonNullable<Seen['track']>) {
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const [left, top] = [Math.min(...xs), Math.min(...ys)]
  const [width, height] = [Math.max(...xs) - left, Math.max(...ys) - top]
  const zoom = Math.min(330 / width, 200 / height)
  const tall = height * zoom + 100
  const dots = points.map((p): Spot => [
    260 + (p.x - left - width / 2) * zoom,
    50 + (p.y - top) * zoom,
  ])
  return (
    <figure className="bn-track">
      <svg
        viewBox={`0 0 520 ${tall}`}
        role="img"
        aria-label={`Position of the dot on ${points.length} nights, joined in order`}
      >
        <polyline
          points={dots.map((dot) => dot.join()).join(' ')}
          fill="none"
          stroke="var(--blue)"
          strokeWidth="1"
          opacity=".35"
        />
        {points.map((p, i) => (
          <g key={i} transform={`translate(${dots[i].join()})`}>
            <title>{p.label}</title>
            {p.test && <circle r="9" fill="none" stroke="var(--blue)" />}
            <circle r="4.5" fill="var(--blue)" />
          </g>
        ))}
        {[0, points.length - 1].map((i) => (
          <text
            key={i}
            {...beside(dots[i], dots)}
            fontSize="15"
            fill="currentColor"
            paintOrder="stroke"
            stroke="white"
            strokeWidth="6"
          >
            {points[i].month}
          </text>
        ))}
      </svg>
      <figcaption>Where the dot was among the stars, joined night by night. {scale}</figcaption>
    </figure>
  )
}

function Cutouts({ rows }: { rows: Seen['cutouts'] }) {
  const credits = [...new Set(rows.map((r) => r.attribution).filter(Boolean))].join(', ')
  return (
    <figure className="bn-cutouts">
      <ul>
        {rows.map((r) => (
          <li key={r.oid + r.exposure}>
            <div>
              <Cutout pixels={r.preview.pixels} label={'Telescope image, ' + r.label} />
              <svg viewBox="0 0 48 48" aria-hidden="true">
                <circle
                  cx={r.preview.x + 0.5}
                  cy={r.preview.y + 0.5}
                  r="5"
                  fill="none"
                  stroke="var(--blue)"
                  strokeWidth=".4"
                />
              </svg>
            </div>
            <span>{r.label}</span>
          </li>
        ))}
      </ul>
      <figcaption>
        The dot, circled in the telescope images. {credits && 'Images: ' + credits + '.'}
      </figcaption>
    </figure>
  )
}

export default function Sightings({ data }: { data: EvidencePage & { world: World } }) {
  const { intro, method, orbit, sightings: seen, standing } = data.world
  const path = orbit?.kind === 'moving-object' && orbit.elements ? orbit : null
  return (
    <section className="bn-seen">
      <h2>{seen?.seen ? 'What we saw' : 'What we did'}</h2>
      <p className="bn-lead">{intro}</p>
      {method && <p className="bn-quiet">How: {method}</p>}
      {seen && <Nights nights={seen.nights} />}
      {seen?.unlinked && <p className="bn-meta">{seen.unlinked}</p>}
      {(path || seen?.track || !!seen?.cutouts.length) && (
        <div className="bn-views">
          {!!seen?.cutouts.length && <Cutouts rows={seen.cutouts} />}
          {seen?.track && <Track {...seen.track} />}
          {path && (
            <OrbitPlot
              rows={[{ oid: path.body, graphic: path, settled: standing.state === 'supported' }]}
              selected={path.body}
            />
          )}
        </div>
      )}
    </section>
  )
}
