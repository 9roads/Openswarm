import { blue, orange } from './orbit_style'
import type { Plot } from './types'
export default function Directions({ perihelia, size }: Plot<'orbital-hypothesis'>) {
  if (!perihelia) return null
  return (
    <figure className="bn-directions">
      <svg
        viewBox="-155 -110 310 220"
        role="img"
        aria-label="Longitude of closest approach for each orbit"
      >
        {[42, 90].map((r) => (
          <circle
            key={r}
            r={r}
            fill="none"
            stroke="currentColor"
            opacity=".22"
            strokeDasharray={r === 42 ? '2 3' : undefined}
          />
        ))}
        <circle r="4" fill={orange} />
        {perihelia.map((angle, i) => (
          <g key={i} transform={`rotate(${-angle})`}>
            <path d="M8 0H90" stroke={blue} opacity=".32" />
            <circle cx={90} r="3.5" fill={blue} />
          </g>
        ))}
      </svg>
      <figcaption>{size} orbits · Directions of closest approach to the Sun</figcaption>
    </figure>
  )
}
