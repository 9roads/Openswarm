import { memo } from 'react'
import System from './system'
import Belt from './belt'
import { blue } from './orbit_style'

export default memo(function ObjectiveDiagram({ scope }: { scope: string }) {
  const icy = scope === 'icy-bodies'
  const dwarf = scope === 'dwarf-planets'
  const label = icy
    ? 'Small icy worlds in a belt beyond Neptune'
    : dwarf
      ? 'An example of a larger body on an elongated orbit'
      : 'A hypothetical distant orbit for Planet Nine'
  return (
    <svg viewBox="0 0 240 136" className="bn-diagram" role="img" aria-label={label}>
      {icy ? (
        <g transform="translate(113 66) rotate(-13)">
          <Belt count={285} radius={74} />
          <System scale={0.26} />
          <circle cx="-56" cy="-25" r="3" fill={blue} />
          <circle cx="16" cy="42" r="2.4" fill={blue} />
        </g>
      ) : dwarf ? (
        <g transform="translate(84 74) rotate(-12)">
          <System scale={0.19} />
          <g transform="rotate(-7)">
            <ellipse
              cx="39"
              rx="99"
              ry="36"
              fill="none"
              stroke="currentColor"
              strokeWidth=".95"
              pathLength="1"
              className="bn-draw"
            />
            <circle cx="110" cy="-25.1" r="6" fill={blue} />
          </g>
        </g>
      ) : (
        <g transform="translate(117 66) rotate(-12)">
          <ellipse
            rx="101"
            ry="49"
            stroke={blue}
            strokeOpacity=".07"
            strokeWidth="17"
            fill="none"
          />
          <ellipse
            rx="101"
            ry="49"
            stroke={blue}
            strokeWidth="1.3"
            fill="none"
            strokeDasharray="4 4"
          />
          <g transform="translate(-32 0)">
            <System scale={0.106} />
          </g>
          <g transform="translate(91 -21.25) rotate(12)">
            <circle r="10" stroke={blue} fill="white" strokeWidth="1.25" />
            <text y="4.3" textAnchor="middle" fill={blue} fontSize="13">
              ?
            </text>
          </g>
        </g>
      )}
    </svg>
  )
})
