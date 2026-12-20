import { Link, useHttp } from '@adonisjs/inertia/react'
import { ArrowRight, Eye, EyeOff } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Data } from '@generated/data'
import FieldPixels from '~/components/field_pixels'

export default function NeptuneSequence({ sequence }: { sequence: Data.Neptune['sequence'] }) {
  const { field, frames, id, telescope } = sequence
  const strip = useRef<HTMLDivElement>(null)
  const [markers, setMarkers] = useState(true)
  const [failed, setFailed] = useState(false)
  const request = useHttp({ route: 'neptune.field', routeParams: { field } })
  const tile = request.response
  function load() {
    setFailed(false)
    void request.submit().catch(() => setFailed(true))
  }
  const loadImages = useEffectEvent(load)
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        observer.disconnect()
        loadImages()
      },
      { rootMargin: '480px 0px' }
    )
    observer.observe(strip.current!)
    return () => observer.disconnect()
  }, [])

  // Keep the same crop across exposures, with room for detector offsets.
  const xs = frames.map((f) => f.x)
  const ys = frames.map((f) => f.y)
  const width = Math.max(
    72,
    Math.max(...xs) - Math.min(...xs) + 32,
    Math.max(...ys) - Math.min(...ys) + 32
  )
  function origin(points: number[]) {
    const centre = (Math.min(...points) + Math.max(...points)) / 2
    return Math.max(0, Math.min((tile?.size ?? 0) - width, Math.round(centre - width / 2)))
  }
  const left = origin(xs)
  const top = origin(ys)
  return (
    <section className="np-feature" aria-labelledby="sequence-title">
      <div className="np-wrap np-split">
        <div className="np-lede">
          <p className="np-kicker">{id ? 'Confirmed · ' + id : 'Practice example'}</p>
          <h2 id="sequence-title">One object, three visits.</h2>
          <p>
            {id
              ? 'The rings mark three detections of the same simulated object. A second researcher reproduced the track.'
              : 'Try spotting the simulated object in each image. This practice field is separate from the score.'}
          </p>
          <Link className="np-more" route="neptune" qs={id ? { track: id } : { view: 'survey' }}>
            {id ? 'Inspect this track' : 'Open practice field'} <ArrowRight size={17} />
          </Link>
        </div>
        <div ref={strip}>
          <div className="np-row np-strip-head">
            <span>
              {telescope} · Field {field}
            </span>
            <button type="button" disabled={!tile} onClick={() => setMarkers(!markers)}>
              {markers ? <EyeOff size={16} /> : <Eye size={16} />}
              {markers ? 'Hide markers' : 'Show markers'}
            </button>
          </div>
          {failed ? (
            <p className="notice">
              Images unavailable.{' '}
              <button type="button" onClick={load}>
                Retry
              </button>
            </p>
          ) : (
            <div className="np-strip" aria-busy={!tile}>
              {frames.map(({ index, offset, x, y }) => (
                <figure key={index}>
                  <div className="np-photo">
                    {tile && (
                      <div
                        className="np-pixels"
                        style={{
                          width: (100 * tile.size) / width + '%',
                          left: (-100 * left) / width + '%',
                          top: (-100 * top) / width + '%',
                        }}
                      >
                        <FieldPixels tile={tile} index={index} />
                      </div>
                    )}
                    {markers && tile && (
                      <svg
                        aria-hidden="true"
                        viewBox={`${left - 0.5} ${top - 0.5} ${width} ${width}`}
                      >
                        <circle
                          cx={x}
                          cy={y}
                          r={width * 0.09}
                          fill="none"
                          stroke="#99c1ff"
                          strokeWidth="1.5"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                    )}
                  </div>
                  <figcaption>{offset}</figcaption>
                </figure>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  )
}
