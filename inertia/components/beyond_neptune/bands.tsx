// A ring in three logo colours, seen at an angle, like the bands of the marks.
const warm = ['var(--red)', 'var(--orange)', 'var(--yellow)']
const cool = ['var(--navy)', 'var(--blue)', 'var(--sky)']

export default function Bands({ radius, tone }: { radius: number; tone: 'warm' | 'cool' }) {
  const width = 8.5
  return (
    <g fill="none" strokeWidth={width} transform="scale(1 .57)">
      {(tone === 'warm' ? warm : cool).map((color, i) => (
        <circle key={color} r={radius - (i + 0.5) * (width - 0.5)} stroke={color} />
      ))}
    </g>
  )
}
