import { memo, useId } from 'react'
import { blue } from './orbit_style'
import type { Plot } from './types'

// Scale the disks by diameter. Shading is illustrative, including the candidate.
const Disk = memo(function ShadedDisk({ x, r, active }: { x: number; r: number; active: boolean }) {
  const id = useId()
  const color = active ? blue : 'currentColor'
  return (
    <g transform={`translate(${x} 122)`}>
      <defs>
        <radialGradient id={id} cx=".28" cy=".28" r=".72">
          <stop stopColor={color} stopOpacity=".025" />
          <stop offset=".52" stopColor={color} stopOpacity=".12" />
          <stop offset=".89" stopColor={color} stopOpacity=".48" />
          <stop offset="1" stopColor={color} stopOpacity=".86" />
        </radialGradient>
        <pattern
          id={id + '-lines'}
          width="3"
          height="3"
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(32)"
        >
          <path d="M0 0V3" stroke={color} opacity=".4" />
        </pattern>
      </defs>
      {active && <circle r={r + 8} fill="none" stroke={blue} strokeDasharray="3 4" />}
      <circle r={r} fill={`url(#${id})`} stroke={color} />
      <circle r={r} fill={`url(#${id}-lines)`} />
    </g>
  )
})

export default function SizePlot({
  body,
  diameter,
  measurement,
  bare,
}: Plot<'physical-characterization'> & { bare?: boolean }) {
  if (!diameter) return null
  const objects = [
    { name: body, km: diameter, label: measurement },
    { name: 'Ceres', km: 952, label: '952 km' },
    { name: 'Pluto', km: 2377, label: '2,377 km' },
    { name: 'Moon', km: 3480, label: '3,480 km' },
  ]
  const scale = 91 / Math.max(3480, diameter)
  return (
    <figure className="bn-sizes">
      <svg
        viewBox="0 0 660 296"
        role="img"
        aria-label={'Diameter comparison for ' + body + ' with Ceres, Pluto and the Moon'}
      >
        <path d="M0 122H660" stroke="currentColor" opacity=".23" strokeDasharray="2 5" />
        {objects.map(({ name, km, label }, i) => {
          const x = [104, 247, 369, 558][i]
          return (
            <g key={i}>
              <Disk x={x} r={km * scale} active={i === 0} />
              <g fontSize="20" textAnchor="middle" fill={i === 0 ? blue : 'currentColor'}>
                <text x={x} y={252}>
                  {name.length > 13 ? 'Candidate' : name}
                </text>
                <text x={x} y={277} opacity={i === 0 ? 1 : 0.72}>
                  {label}
                </text>
              </g>
            </g>
          )
        })}
      </svg>
      {!bare && (
        <figcaption>
          <b>{body}</b> next to worlds we know. Sizes to scale, shapes illustrative.
        </figcaption>
      )}
    </figure>
  )
}
