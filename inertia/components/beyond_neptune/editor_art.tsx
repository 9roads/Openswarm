import type { Edition } from './types'

export default function EditorArt({
  drawing,
  cover = false,
}: {
  drawing: Edition['drawing']
  cover?: boolean
}) {
  if (!drawing) return null
  return (
    <svg
      className={cover ? 'bn-art' : 'bn-sketch'}
      data-testid={cover ? 'story-cover' : 'highlight-drawing'}
      aria-hidden="true"
      viewBox={cover ? '0 0 740 430' : '0 0 180 120'}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {drawing.shapes.map((shape, i) => {
        const style = {
          stroke: shape.stroke,
          fill: shape.fill,
          strokeWidth: shape.strokeWidth,
          opacity: shape.opacity,
          strokeDasharray: shape.dash || undefined,
        }
        return shape.kind === 'circle' ? (
          <circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} {...style} />
        ) : (
          <path key={i} d={shape.d} {...style} />
        )
      })}
    </svg>
  )
}
