import { useEffect, useRef } from 'react'

// An illustration, independent of the survey. The belt never encodes target locations.
export default function NeptuneOrbits() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return

    // A repeatable distribution keeps the belt still across navigation and live updates.
    let seed = 41
    function random() {
      seed = (seed * 16807) % 2147483647
      return seed / 2147483647
    }
    const ratio = 2
    element.width = 1000 * ratio
    element.height = 600 * ratio
    context.scale(ratio, ratio)
    context.translate(500, 300)
    context.rotate(-0.2)
    context.fillStyle = 'black'
    for (let i = 0; i < 7700; i++) {
      const angle = random() * Math.PI * 2
      const radius = 282 + (random() + random()) * 82 + 320 * random() ** 10
      const spread = 26 + 185 * random() ** 4
      const x = radius * Math.cos(angle)
      const y = radius * 0.41 * Math.sin(angle) + spread * (random() - random())
      const size = 0.32 + 0.64 * random() + 1.65 * random() ** 70
      context.globalAlpha = 0.37 + random() * 0.63
      context.beginPath()
      context.arc(x, y, size, 0, Math.PI * 2)
      context.fill()
    }
  }, [])

  return (
    <div className="np-orbits" aria-hidden="true">
      <canvas ref={canvas} />
      <svg viewBox="0 0 1000 600" fill="currentColor">
        <g transform="translate(500 300) rotate(-11.46)">
          {[46, 83, 158, 247].map((r) => (
            <ellipse
              key={r}
              rx={r}
              ry={r * 0.41}
              stroke="currentColor"
              strokeWidth="0.85"
              opacity={r === 247 ? 0.5 : 0.22}
              fill="none"
            />
          ))}
          <circle r="4.7" fill="#f29200" />
          <circle cx="-24" cy="16.1" r="2" />
          <circle cx="69" cy="-19" r="2.6" />
          <circle cx="-143" cy="-27.5" r="2.5" />
          <circle cx="-56" cy="-98.6" r="3.3" />
        </g>
      </svg>
      <span className="np-sun">Sun</span>
      <span className="np-neptune">
        Neptune <span>30 au</span>
      </span>
    </div>
  )
}
