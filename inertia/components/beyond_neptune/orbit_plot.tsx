import { blue, orange } from './orbit_style'
import Belt from './belt'
import type { Candidate, Plot } from './types'

const giants = [5.2, 9.6, 19.2, 30]

function OuterPlanets({ scale }: { scale: number }) {
  return (
    <g fill="none" stroke="currentColor">
      {giants.map((a) => (
        <circle
          key={a}
          r={a * scale}
          opacity={a === 30 ? 0.75 : 0.3}
          strokeWidth={a === 30 ? 1.6 : 1}
        />
      ))}
    </g>
  )
}

// The giant planets crowd together at the scale of a distant orbit.
// Enlarge the same reference rings separately, keeping both fits at one scale.
function NeptuneDetail() {
  return (
    <g pointerEvents="none">
      <path
        d="M114 94 L286 179"
        fill="none"
        stroke="currentColor"
        opacity=".32"
        strokeDasharray="3 4"
      />
      <g transform="translate(73 70) rotate(-12)">
        <g transform="scale(1 .58)">
          <OuterPlanets scale={2} />
        </g>
        <circle r="4" fill={orange} />
        <circle cx="60" r="4" fill="currentColor" />
      </g>
      <text x="75" y="20" textAnchor="middle" fontSize="18">
        Neptune
      </text>
    </g>
  )
}

type Elements = NonNullable<Plot<'moving-object'>['elements']>

// Project the fitted ellipse about its focus. No anomaly is supplied, so the
// marker is the nearest point to the Sun, never a current position.
function ellipse(elements: Elements, scale: number) {
  const { axisAU, eccentricity: e, node, inclination, argument } = elements
  const a = axisAU.raw * scale
  return (
    <g
      transform={`rotate(${-node}) scale(1 ${Math.cos((inclination.raw * Math.PI) / 180)}) rotate(${-argument})`}
    >
      <ellipse
        cx={-a * e}
        rx={a}
        ry={a * Math.sqrt(1 - e * e)}
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </g>
  )
}

export default function OrbitPlot({
  rows,
  selected,
  choose,
  bare,
}: {
  rows: (Pick<Candidate, 'oid' | 'graphic'> & { settled: boolean })[]
  selected: string
  choose?: (oid: string) => void
  bare?: boolean
}) {
  const paths = rows.flatMap(({ oid, graphic: g, settled }) =>
    g.kind === 'moving-object' && g.elements
      ? [{ oid, elements: g.elements, body: g.body, settled }]
      : []
  )
  if (!paths.length) return null
  const scale =
    264 / Math.max(34, ...paths.map(({ elements: e }) => e.axisAU.raw * (1 + e.eccentricity)))
  const distant = scale <= 1.8
  const current = paths.find((p) => p.oid === selected) ?? paths[0]
  const e = current.elements
  const rad = Math.PI / 180
  const u = Math.cos(e.argument * rad)
  const v = -Math.sin(e.argument * rad) * Math.cos(e.inclination.raw * rad)
  const r = e.axisAU.raw * (1 - e.eccentricity) * scale
  const x = r * (u * Math.cos(e.node * rad) + v * Math.sin(e.node * rad))
  const y = 0.58 * r * (v * Math.cos(e.node * rad) - u * Math.sin(e.node * rad))
  return (
    <figure className="bn-orbits">
      <svg
        viewBox="0 0 620 380"
        aria-label="Fitted orbits relative to Neptune"
        role={choose ? 'group' : 'img'}
      >
        {distant && <NeptuneDetail />}
        <g transform="translate(310 190) rotate(-12)">
          <g opacity=".43" transform={`scale(${Math.min(1, scale / 5)})`}>
            <Belt count={610} radius={215} />
          </g>
          <g transform="scale(1 .58)">
            <OuterPlanets scale={scale} />
            {paths.map((p) => (
              <g
                key={p.oid}
                stroke={p === current ? blue : 'currentColor'}
                strokeWidth={p === current ? 1.7 : 0.85}
                opacity={p === current ? 1 : 0.47}
                strokeDasharray={p.settled ? undefined : '5 5'}
              >
                {ellipse(p.elements, scale)}
              </g>
            ))}
            {choose &&
              paths.map((p) => (
                <g
                  key={p.oid}
                  stroke="transparent"
                  strokeWidth={9}
                  role="button"
                  aria-label={'Highlight ' + p.body}
                  aria-pressed={p === current}
                  tabIndex={0}
                  className="bn-orbit-hit"
                  onClick={() => choose(p.oid)}
                  onKeyDown={(ev) => {
                    if (ev.key !== 'Enter' && ev.key !== ' ') return
                    ev.preventDefault()
                    choose(p.oid)
                  }}
                >
                  {ellipse(p.elements, scale)}
                </g>
              ))}
          </g>
          <g pointerEvents="none">
            <circle r={distant ? 3 : 5} fill={orange} />
            {!distant && (
              <g transform={`translate(${-30 * scale} 0) rotate(12)`}>
                <circle r={5} fill="currentColor" />
                <text
                  y={-11}
                  textAnchor="middle"
                  fontSize="16"
                  paintOrder="stroke"
                  stroke="white"
                  strokeWidth="5"
                >
                  Neptune
                </text>
              </g>
            )}
            <circle cx={x} cy={y} r={16} fill={blue} opacity=".13" />
            <circle cx={x} cy={y} r={6} fill={blue} stroke="white" strokeWidth="2" />
          </g>
        </g>
      </svg>
      {!bare && (
        <figcaption>
          The orbit of <b>{current.body}</b>. The dot marks its closest point to the Sun.
        </figcaption>
      )}
    </figure>
  )
}
