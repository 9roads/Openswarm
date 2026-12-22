import { blue } from './orbit_style'
import type { Plot } from './types'
export default function Recovery(g: Plot<'search-limit'>) {
  const rate = g.recovered.raw / g.denominator.raw
  return (
    <figure className="bn-recovery">
      <svg
        viewBox="0 0 420 125"
        role="img"
        aria-label={g.recovered.formatted + ' of ' + g.denominator.formatted + ' recovered'}
      >
        {Array.from({ length: 100 }, (_, i) => (
          <circle
            key={i}
            cx={10 + (i % 20) * 21}
            cy={17 + Math.floor(i / 20) * 23}
            r="6.8"
            fill={i < Math.round(rate * 100) ? blue : 'var(--rule)'}
          />
        ))}
      </svg>
      <figcaption>
        <b>{g.recovered.formatted}</b> of {g.denominator.formatted} test objects recovered
      </figcaption>
    </figure>
  )
}
