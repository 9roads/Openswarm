import { memo } from 'react'
import Bands from './bands'

// Every story gets its own drawing from its ID. It shows the idea, not a measurement.
function numbers(id: string) {
  let seed = 7
  for (const letter of id) seed = Math.imul(seed ^ letter.charCodeAt(0), 0x5bd1e995)
  // Neighbouring IDs should not draw neighbouring pictures.
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
}

// Three nights of one patch of sky. The stars stay, one dot moves.
function Nights({ next }: { next: () => number }) {
  const stars = Array.from({ length: 34 }, () => ({
    x: 14 + next() * 152,
    y: 14 + next() * 212,
    r: 0.9 + 3.6 * next() ** 5,
  }))
  const from = { x: 34 + next() * 22, y: 70 + next() * 110 }
  const by = { x: 38 + next() * 8, y: (next() - 0.5) * 70 }
  const frames = [0, 1, 2].map((i) => ({
    left: 74 + i * 206,
    x: from.x + by.x * i,
    y: Math.min(214, Math.max(26, from.y + by.y * i)),
  }))
  return (
    <>
      {frames.map(({ left, x, y }) => (
        <g key={left} transform={`translate(${left} 95)`}>
          <rect width="180" height="240" fill="#fff" />
          {stars.map((s) => (
            <circle key={s.x} cx={s.x} cy={s.y} r={s.r} fill="currentColor" />
          ))}
          <circle cx={x} cy={y} r="17" fill="#fff" stroke="var(--blue)" strokeWidth="1.5" />
          <circle cx={x} cy={y} r="5" fill="var(--blue)" />
        </g>
      ))}
      <path
        d={frames.map(({ left, x, y }, i) => `${i ? 'L' : 'M'}${left + x} ${95 + y}`).join('')}
        fill="none"
        stroke="var(--blue)"
        strokeDasharray="3 6"
        opacity=".55"
      />
    </>
  )
}

// Paths around the Sun, two of them in the colours of the marks.
function Paths({ next }: { next: () => number }) {
  const angle = -34 + next() * 26
  const [warm, cool] = [150 + next() * 40, 300 + next() * 50]
  const spot = (radius: number, at: number) => ({
    cx: radius * Math.cos(at),
    cy: radius * 0.57 * Math.sin(at),
  })
  return (
    <g transform={`translate(${300 + next() * 140} 225) rotate(${angle})`}>
      <g transform="scale(1 .57)" fill="none" stroke="var(--blue)" strokeOpacity=".28">
        {[70, 235, 430, 540].map((r) => (
          <circle key={r} r={r} />
        ))}
      </g>
      <Bands radius={warm} tone="warm" />
      <Bands radius={cool} tone="cool" />
      <circle r="22" fill="var(--orange)" />
      <circle {...spot(235, 3.4 + next())} r="7" fill="var(--blue)" />
      <circle {...spot(430, 5.4 + next())} r="9" fill="var(--navy)" />
    </g>
  )
}

export default memo(function StoryArt({ id }: { id: string }) {
  const next = numbers(id)
  const Picture = next() < 0.5 ? Nights : Paths
  return (
    <svg
      className="bn-art"
      viewBox="0 0 740 430"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
    >
      <Picture next={next} />
    </svg>
  )
})
