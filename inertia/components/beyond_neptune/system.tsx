import { squash, blue, orange } from './orbit_style'

export default function System({ scale = 1 }: { scale?: number }) {
  return (
    <g transform={`scale(${scale})`}>
      {[12, 20, 36, 64, 117, 185].map((r, i) => {
        const a = [2.5, 4.0, 5.9, 1.9, 3.8, 0.47][i]
        const x = r * Math.cos(a)
        const y = r * squash * Math.sin(a)
        return (
          <g key={r}>
            <ellipse
              rx={r}
              ry={r * squash}
              fill="none"
              stroke="currentColor"
              strokeOpacity={0.35}
              strokeWidth={scale === 1 ? 0.96 : 1.55}
            />
            <circle
              cx={x}
              cy={y}
              r={[1.8, 2, 4.6, 4.2, 3.3, 5.2][i]}
              fill={i === 5 ? blue : 'currentColor'}
            />
            {i === 3 && (
              <ellipse
                cx={x}
                cy={y}
                rx="8"
                ry="1.7"
                fill="none"
                stroke="currentColor"
                strokeWidth=".95"
                transform={`rotate(-17 ${x} ${y})`}
              />
            )}
          </g>
        )
      })}
      <circle r={scale === 1 ? 6.2 : 10} fill={orange} />
    </g>
  )
}
