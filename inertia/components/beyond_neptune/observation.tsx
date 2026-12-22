import Pixels from './pixels'
import type { Measure } from './types'

export default function Observation({ m }: { m: Measure }) {
  return (
    <article>
      <div className="bn-meta">
        {m.utcMidpoint} · {m.observatory} · {m.band} band
      </div>
      <h3>
        {m.exposure} · {m.label}
      </h3>
      <p>{m.method}</p>
      {m.kind === 'detection' || m.kind === 'prediction' ? (
        <>
          <p>
            {m.frame} · RA {m.ra.formatted} · Dec {m.dec.formatted} · uncertainty{' '}
            {m.sigmaArcsec.formatted}
          </p>
          {m.kind === 'detection' ? (
            <>
              {m.fluxLabel && <p>Flux {m.fluxLabel}</p>}
              <p>Published source · {m.publishedSource}</p>
              <Pixels detection={m} />
            </>
          ) : (
            <p>
              Model · {m.model} · Search radius {m.radiusArcsec.formatted}
            </p>
          )}
        </>
      ) : m.kind === 'upper-limit' ? (
        <p>
          Depth {m.depth.formatted} across {m.coverage.formatted} of the stated region.{' '}
          {m.exclusions}
        </p>
      ) : (
        <p>{m.reason}</p>
      )}
      <p className="bn-meta">
        Native time {m.nativeTime} {m.scale} · {m.durationSeconds.formatted} · Inputs {m.inputs}
      </p>
    </article>
  )
}
