import type { Check } from './types'

type Position = NonNullable<NonNullable<Check['outcome']>['position']>

// Both positions come from stored coordinates, so the drawing is to scale.
export default function PositionDrawing({ position: p }: { position: Position }) {
  const scale = 78 / Math.max(p.radius.raw, p.separation.raw + p.sigma)
  const turn = (p.bearing * Math.PI) / 180
  const offset = p.separation.raw * scale
  const x = -Math.sin(turn) * offset
  const y = -Math.cos(turn) * offset
  return (
    <figure className="bn-hit">
      <svg
        viewBox="-90 -90 180 180"
        role="img"
        aria-label={`Found ${p.separation.formatted} from the predicted position, ${p.inside ? 'inside' : 'outside'} a circle of ${p.radius.formatted}`}
      >
        <circle
          r={p.radius.raw * scale}
          fill="none"
          stroke="currentColor"
          strokeDasharray="3 4"
          opacity=".55"
        />
        <path d="M-6 0H6M0 -6V6" stroke="currentColor" />
        <path d={`M0 0L${x} ${y}`} stroke="var(--blue)" opacity=".5" />
        <circle cx={x} cy={y} r={p.sigma * scale} fill="var(--blue)" opacity=".12" />
        <circle cx={x} cy={y} r="4.5" fill="var(--blue)" />
      </svg>
      <figcaption>
        On {p.date} it was {p.separation.formatted} from the predicted spot,{' '}
        {p.inside ? 'inside' : 'outside'} the {p.radius.formatted} circle set in advance. One
        arcsecond (″) is a small coin seen from 5 km away.
      </figcaption>
    </figure>
  )
}
