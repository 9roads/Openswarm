import { squash } from './orbit_style'

// A deterministic, illustrative belt. It never uses or represents submissions.
// Group the points into a few paths to avoid thousands of DOM nodes per timer tick.
export default function Belt({
  count,
  radius,
  wide = false,
}: {
  count: number
  radius: number
  wide?: boolean
}) {
  let seed = 217
  function uniform() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  function noise() {
    return uniform() + uniform() + uniform() + uniform() - 2
  }
  const groups = ['', '', '', '']
  for (let n = 0; n < count; n++) {
    const sparse = uniform() < 0.27
    const a = uniform() * Math.PI * 2
    const r = radius * (1 + noise() * 0.135 + (sparse ? uniform() * 0.57 : 0))
    const x = r * Math.cos(a)
    const y = r * squash * Math.sin(a) + radius * noise() * (sparse ? 0.26 : 0.055)
    const group = uniform() < 0.05 ? 3 : Math.floor(uniform() * 3)
    groups[group] += 'M' + x.toFixed(1) + ' ' + y.toFixed(1) + 'h.01'
  }
  return groups.map((d, i) => (
    <path
      key={i}
      d={d}
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth={(wide ? [1.05, 1.52, 2, 2.85] : [1.2, 1.6, 2, 2.8])[i]}
      opacity={[0.52, 0.68, 0.83, 1][i]}
    />
  ))
}
