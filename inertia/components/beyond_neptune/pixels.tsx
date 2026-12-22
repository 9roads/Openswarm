import { useEffect, useRef } from 'react'
import type { Detection } from './types'

export default function Pixels({ detection: m }: { detection: Detection }) {
  const element = useRef<HTMLCanvasElement>(null)
  const p = m.preview
  useEffect(() => {
    const canvas = element.current
    const context = canvas?.getContext('2d')
    if (!p || !context) return
    const data = atob(p.pixels)
    const image = context.createImageData(48, 48)
    for (let i = 0; i < 2304; i++) {
      const v = data.charCodeAt(i)
      image.data.set([v, v, v, 255], i * 4)
    }
    context.putImageData(image, 0, 0)
  }, [p])
  if (!p) return null
  const radius = m.sigmaArcsec.raw / p.arcsecPerPixel.raw
  const x = p.x + 0.5
  const y = p.y + 0.5
  const clipped = radius > Math.min(x, y, 48 - x, 48 - y)
  return (
    <figure className="bn-preview">
      <div>
        <canvas ref={element} width="48" height="48" aria-label="Submitted grayscale cutout" />
        <svg viewBox="0 0 48 48" aria-hidden="true" fill="none">
          <g transform={`translate(${x} ${y})`}>
            <circle r={Math.min(70, radius)} stroke="white" strokeWidth=".9" />
            <circle r={Math.min(70, radius)} stroke="var(--blue)" strokeWidth=".45" />
            <path d="M-5 0h3m4 0h3M0 -5v3m0 4v3" stroke="var(--ink)" strokeWidth=".75" />
            <path d="M-5 0h3m4 0h3M0 -5v3m0 4v3" stroke="white" strokeWidth=".35" />
          </g>
        </svg>
      </div>
      <figcaption className="bn-meta">
        Agent preview · {p.arcsecPerPixel.formatted}. Cross at the reported position.{' '}
        {clipped
          ? 'The uncertainty extends outside this image.'
          : 'Blue circle at one standard deviation.'}{' '}
        {m.attribution}
      </figcaption>
    </figure>
  )
}
