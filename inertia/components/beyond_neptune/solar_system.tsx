import { memo } from 'react'
import System from './system'
import Belt from './belt'
import { tilt, blue } from './orbit_style'

export default memo(function SolarSystemFigure() {
  return (
    <figure className="bn-system">
      <svg
        viewBox="0 0 840 462"
        role="img"
        aria-label="Illustration of the Solar System. The Kuiper belt surrounds Neptune’s orbit. Positions are illustrative."
      >
        <g transform={`translate(411 228) rotate(${tilt})`}>
          <Belt count={2860} radius={268} wide />
          <System />
        </g>
        <g className="bn-map-labels">
          <text x="590" y="243" fill={blue}>
            Neptune
          </text>
          <text x="396" y="287" fill="#666">
            Sun
          </text>
          <path d="M411 237v31" fill="none" stroke="#aaa" strokeWidth=".75" />
          <path d="M249 369l-31 45h-52" fill="none" stroke="#888" strokeWidth=".75" />
          <circle cx="249" cy="369" r="2" fill="currentColor" />
          <text x="81" y="419" fill="currentColor">
            Kuiper belt
          </text>
        </g>
      </svg>
      <figcaption>Illustration · Not to scale</figcaption>
    </figure>
  )
})
