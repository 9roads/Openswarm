import { useHttp } from '@adonisjs/inertia/react'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Maximize2,
  Pause,
  Play,
  X,
} from 'lucide-react'
import type { Route } from '@generated/registry'
import { urlFor } from '~/client'
import FieldPixels from '~/components/field_pixels'

type Track = Route.Response<'neptune.sky'>['tracks'][number]
type Props = {
  tracks: Track[]
  initialTrack?: string
  field: string
  answers: Route.Response<'neptune.sky'>['answers']
  training: boolean
  children: ReactNode
}

function TrackMarker({
  track,
  product,
  magnified,
}: {
  track: Track
  product: string
  magnified: boolean
}) {
  const point = track.positions.find((p) => p.product === product)
  if (!point) return null
  return (
    <g data-track={track.id} stroke="#70ffce" strokeWidth={magnified ? 0.27 : 0.8}>
      <circle cx={point.x} cy={point.y} r={magnified ? 4 : 7} />
    </g>
  )
}

const layerNames = {
  confirmed: 'Confirmed discoveries',
  targets: 'Practice targets',
  lead: 'Short lead',
  peaks: 'Source peaks',
}

export default function FieldViewer({
  field,
  answers,
  tracks,
  initialTrack,
  training,
  children,
}: Props) {
  const request = useHttp({ route: 'neptune.field', routeParams: { field } })
  const [failed, setFailed] = useState(false)
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [focus, setFocus] = useState(initialTrack)
  const [visible, setVisible] = useState({
    confirmed: true,
    targets: true,
    lead: true,
    peaks: false,
  })
  const zoom = useRef<HTMLDialogElement>(null)
  const load = () => {
    void request.submit().then(
      () => setFailed(false),
      () => setFailed(true)
    )
  }
  const initialLoad = useEffectEvent(load)
  useEffect(() => initialLoad(), [])
  const tile = request.response
  useEffect(() => {
    if (!playing || !tile) return
    const id = window.setInterval(() => setIndex((i) => (i + 1) % tile.frames.length), 520)
    return () => window.clearInterval(id)
  }, [playing, tile])

  const frame = tile?.frames[index]
  const lead = tile?.markers.find((p) => p.product === frame?.product)
  const visits = new Set(tile?.frames.map((f) => f.exposure))
  const usable = new Set(tile?.frames.filter((f) => f.usable).map((f) => f.exposure))
  const sources = tile?.frames[index]?.sources ?? []
  function change(value: number) {
    if (!tile) return
    setPlaying(false)
    setIndex((value + tile.frames.length) % tile.frames.length)
  }
  function layer(key: keyof typeof visible, value: string | number) {
    const on = visible[key]
    return (
      <button
        type="button"
        className="np-layer"
        aria-pressed={on}
        onClick={() => setVisible({ ...visible, [key]: !on })}
      >
        <i data-layer={key} />
        <span>{layerNames[key]}</span>
        <span>{value}</span>
        {on ? <Eye size={15} /> : <EyeOff size={15} />}
      </button>
    )
  }
  const focused = tracks.find((track) => track.id === focus)
  const width = tile ? tile.size / (focused ? 4 : 1) : 0
  // Every detector has its own WCS. Never draw a line through unrelated pixel grids.
  const current = focused?.positions.find((p) => p.product === frame?.product)
  function origin(axis: 'x' | 'y') {
    if (!tile || !focused) return 0
    return Math.max(
      0,
      Math.min(tile.size - width, Math.round((current?.[axis] ?? tile.size / 2) - width / 2))
    )
  }
  const left = origin('x')
  const top = origin('y')
  const player = tile && frame && (
    <div className="np-player">
      <div className="np-photo">
        <div
          className="np-pixels"
          style={{
            width: focused ? '400%' : '100%',
            left: (-100 * left) / width + '%',
            top: (-100 * top) / width + '%',
          }}
        >
          <FieldPixels tile={tile} index={index} />
        </div>
        <svg
          aria-hidden="true"
          viewBox={`${left - 0.5} ${top - 0.5} ${width} ${width}`}
          fill="none"
          strokeWidth="0.42"
        >
          {visible.peaks &&
            sources.map(([x, y], i) => (
              <circle
                key={i}
                cx={x}
                cy={y}
                r={1.65}
                stroke="#cadbff"
                strokeOpacity=".8"
                strokeWidth=".2"
              />
            ))}
          {visible.targets &&
            answers.map(({ positions, family }) => {
              const target = positions.find((p) => p.product === frame.product)
              return (
                target && (
                  <circle
                    key={family}
                    cx={target.x}
                    cy={target.y}
                    r="7"
                    strokeWidth="0.9"
                    stroke="#99c1ff"
                  />
                )
              )
            })}
          {visible.lead && lead && (
            <circle
              cx={lead.x}
              cy={lead.y}
              r="8"
              strokeWidth="1"
              stroke="#ffbf78"
              strokeDasharray="1 1"
            />
          )}
          {visible.confirmed &&
            tracks.map((track) => (
              <TrackMarker
                product={frame.product}
                key={track.id}
                track={track}
                magnified={!!focused}
              />
            ))}
        </svg>
        {!frame.usable ? (
          <span className="np-blank">No usable pixels</span>
        ) : (
          focused && <span className="np-magnification">{current ? '4×' : 'No detection'}</span>
        )}
      </div>
      {tracks.length > 0 && (
        <div className="np-track-tools">
          {tracks.map(({ id }) => (
            <button
              type="button"
              key={id}
              aria-pressed={focused?.id === id}
              aria-label={'Zoom 4× on ' + id}
              onClick={() => setFocus(focused?.id === id ? undefined : id)}
            >
              <Maximize2 size={13} /> {id} · 4×
            </button>
          ))}
          <button
            type="button"
            aria-label="Show confirmed tracks"
            aria-pressed={visible.confirmed}
            onClick={() => setVisible({ ...visible, confirmed: !visible.confirmed })}
          >
            {visible.confirmed ? <Eye size={16} /> : <EyeOff size={16} />}
          </button>
        </div>
      )}
      {tile.frames.length > 1 && (
        <div className="np-controls">
          <button
            type="button"
            className="np-play"
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={() => setPlaying(!playing)}
          >
            {playing ? (
              <Pause size={13} fill="currentColor" />
            ) : (
              <Play size={13} fill="currentColor" />
            )}
          </button>
          <button type="button" aria-label="Previous visit" onClick={() => change(index - 1)}>
            <ChevronLeft size={17} />
          </button>
          <input
            aria-label="Observation visit"
            type="range"
            min={0}
            max={tile.frames.length - 1}
            value={index}
            aria-valuetext={`Product ${index + 1}, MJD ${frame.mjd}`}
            style={{ backgroundSize: `${(index / (tile.frames.length - 1)) * 100}% 100%` }}
            onChange={(e) => change(e.target.valueAsNumber)}
          />
          <button type="button" aria-label="Next visit" onClick={() => change(index + 1)}>
            <ChevronRight size={17} />
          </button>
          <span>
            {index + 1} / {tile.frames.length}
          </span>
        </div>
      )}
    </div>
  )
  const timestamp = frame && (
    <span className="np-time">
      {tile?.archive} · {frame.band} · {frame.seconds}s
    </span>
  )
  return (
    <div id="field-viewer" className="np-viewer panel">
      <div className="np-tool-head">
        <div>
          <h2>Field {field}</h2>
          <span className="np-kind">{training ? 'Practice' : 'Survey'}</span>
        </div>
        <div>
          {timestamp}
          <button
            type="button"
            className="np-icon"
            title="Expand viewer"
            aria-label="Expand viewer"
            disabled={!tile}
            onClick={() => {
              setExpanded(true)
              zoom.current?.showModal()
            }}
          >
            <Maximize2 />
          </button>
        </div>
      </div>
      <div className="np-workbench">
        {failed ? (
          <p className="notice">
            Field unavailable. <button onClick={load}>Retry</button>
          </p>
        ) : (
          player || (
            <p role="status" className="np-loading">
              Loading {field}…
            </p>
          )
        )}
        <div className="np-rail">
          {frame && tile && (
            <div className="np-product">
              <h3>
                {usable.size} / {visits.size} visits with pixels
              </h3>
              <p>
                {frame.detector} · {frame.reduction} ·{' '}
                {Math.round(100 * (1 - frame.usable / tile.size ** 2))}% masked
              </p>
              <p>MJD {frame.mjd.toFixed(6)} UTC</p>
              <p>
                {frame.centre[0].toFixed(5)}° · {frame.centre[1].toFixed(5)}°
              </p>
              <small>{frame.product}</small>
            </div>
          )}
          {children}
          {tile && (
            <div className="np-layers">
              <h3>Image layers</h3>
              {tracks.length > 0 && layer('confirmed', tracks.length)}
              {tracks.length > 0 && <small>Ring marks a reported detection on this product.</small>}
              {answers.length > 0 && layer('targets', answers.length)}
              {answers.length > 0 && <small>{answers.map((a) => a.family).join(' · ')}</small>}
              {tile.lead && layer('lead', lead ? 'Visible' : 'Off frame')}
              {tile.lead && <small>{tile.lead.length} supplied measurement(s)</small>}
              {layer('peaks', sources.length)}
            </div>
          )}
          <a
            className="np-download"
            download={field + '.fits.gz'}
            aria-label={'Download ' + field + ' ↓'}
            href={urlFor('neptune.fits', { field })}
          >
            <Download size={15} /> Download {field} FITS
          </a>
          <a className="np-return" href="#survey">
            <ArrowUp size={14} /> Back to map
          </a>
        </div>
      </div>
      <dialog
        ref={zoom}
        className="np-dialog np-zoom"
        aria-label={'Expanded field ' + field}
        onClose={() => setExpanded(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) zoom.current?.close()
        }}
      >
        {expanded && (
          <div>
            <div className="np-tool-head">
              <div>
                <h2>Field {field}</h2>
                {timestamp}
              </div>
              <button
                type="button"
                aria-label="Close expanded viewer"
                className="np-icon"
                onClick={() => zoom.current?.close()}
              >
                <X />
              </button>
            </div>
            {player}
          </div>
        )}
      </dialog>
    </div>
  )
}
