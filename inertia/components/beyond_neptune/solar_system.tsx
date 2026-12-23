import { memo, useEffect, useEffectEvent, useRef, useState } from 'react'
import System from './system'
import Belt from './belt'
import { tilt, blue } from './orbit_style'
import type { Find } from './sky'

const Drawing = memo(function SolarSystemDrawing() {
  return (
    <figure className="bn-drawing">
      <svg
        viewBox="0 0 840 462"
        role="img"
        aria-label="Illustration of the Solar System. The Kuiper belt surrounds Neptune’s orbit. Positions are illustrative."
      >
        <g transform={`translate(411 228) rotate(${tilt})`}>
          <Belt count={2860} radius={268} wide />
          <System />
        </g>
        <g className="bn-map-labels">
          <text x="590" y="243" fill={blue}>
            Neptune
          </text>
          <text x="396" y="287" fill="#666">
            Sun
          </text>
          <path d="M411 237v31" fill="none" stroke="#aaa" strokeWidth=".75" />
          <path d="M249 369l-31 45h-52" fill="none" stroke="#888" strokeWidth=".75" />
          <circle cx="249" cy="369" r="2" fill="currentColor" />
          <text x="81" y="419" fill="currentColor">
            Kuiper belt
          </text>
        </g>
      </svg>
    </figure>
  )
})

export default function SolarSystem({ finds }: { finds: Find[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [unavailable, fallback] = useState(false)
  const [touched, touch] = useState(false)
  const current = useEffectEvent(() => finds)
  // A heartbeat replaces the props. Only another set of finds restarts the model.
  const names = finds.map((f) => f.name).join()
  useEffect(() => {
    let gone = false
    let destroy: (() => void) | undefined
    void import('./sky')
      .then(({ mount }) => mount(box.current!, current(), () => touch(true)))
      .then((stop) => {
        if (gone) stop()
        else destroy = stop
      })
      .catch(() => {
        if (!gone) fallback(true)
      })
    return () => {
      gone = true
      destroy?.()
    }
  }, [names])
  if (unavailable) return <Drawing />
  return (
    <>
      <div
        ref={box}
        className="bn-sky"
        role="group"
        tabIndex={0}
        aria-label="The Sun, the outer planets and the known worlds beyond Neptune, slowly moving. The arrow keys turn the model."
      />
      <p className="bn-hint">
        <span data-done={touched || undefined}>Drag to turn it.</span>
        {!!finds.length && ' The blue paths are our finds.'}
      </p>
    </>
  )
}
