import type { View } from './types'

type Numbers = View<'progress'>['numbers']

// Illustrations of the process, independent of the survey footprint and measured positions.
function Sky() {
  return (
    <g transform="translate(9 12)" strokeWidth=".85">
      <path d="M0 0H156V96H0Z M39 0V96 M78 0V96 M117 0V96 M0 32H156 M0 64H156" opacity=".24" />
      {Array.from({ length: 60 }, (_, i) => (
        <circle
          key={i}
          cx={4 + ((i * 71) % 149)}
          cy={4 + ((i * i * 31 + 13 * i) % 89)}
          r={i % 4 === 0 ? 1.6 : 1}
          fill="currentColor"
          stroke="none"
        />
      ))}
      <g stroke="var(--blue)">
        <rect
          x="78"
          y="32"
          width="39"
          height="32"
          fill="var(--blue)"
          fillOpacity=".08"
          strokeWidth="1.5"
        />
        <circle cx="97" cy="50" r="3" fill="var(--blue)" />
        <circle cx="97" cy="50" r="8" strokeDasharray="2 2" />
      </g>
    </g>
  )
}

function Nights() {
  return (
    <g strokeWidth=".9">
      <path d="M5 97Q87 83 173 97" opacity=".38" />
      {Array.from({ length: 6 }, (_, i) => (
        <path
          key={i}
          d={`M${9 + i * 9} 87 Q80 ${-51 + i * 15} ${170 - i * 9} 87`}
          strokeDasharray={i % 2 ? '2 4' : '1 0'}
          opacity={0.13 + i * 0.035}
        />
      ))}
      <g fill="currentColor" stroke="none">
        <circle cx="23" cy="65" r="2" />
        <circle cx="62" cy="27" r="1.7" />
        <circle cx="116" cy="37" r="2.1" />
        <circle cx="139" cy="58" r="1.5" />
        <circle cx="159" cy="31" r="1.1" />
        <circle cx="39" cy="19" r="1.1" />
        <circle cx="15" cy="41" r="1.2" />
        <circle cx="123" cy="14" r="1.2" />
      </g>
      <path d="M88 12v15m-7.5-7.5h15M49 53v9m-4.5-4.5h9M150 76v8m-4-4h8" stroke="var(--blue)" />
      <circle cx="88" cy="19.5" r="2.7" fill="var(--blue)" stroke="none" />
      <circle cx="88" cy="62" r="18" stroke="var(--blue)" fill="white" />
      <path d="M82 45a18 18 0 1 0 23 23A19 19 0 0 1 82 45Z" fill="var(--blue)" stroke="none" />
      <path d="M69 100h38m-28 6h18" opacity=".35" />
    </g>
  )
}

function Archive() {
  return (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(${8 + i * 57} ${12 + i * 11})`}>
          <rect width="47" height="58" strokeOpacity=".38" />
          <path
            d="M8 11h.1M15 39h.1M33 8h.1M39 29h.1M7 25h.1M24 49h.1M37 45h.1M23 15h.1"
            strokeWidth="2.3"
            strokeLinecap="round"
          />
          <circle cx={15 + i * 8} cy={21 + i * 6} r="3" fill="var(--blue)" stroke="none" />
          <circle
            cx={15 + i * 8}
            cy={21 + i * 6}
            r="7"
            stroke="var(--blue)"
            strokeOpacity={0.35 + i * 0.3}
          />
        </g>
      ))}
      <path d="M23 33L153 67" stroke="var(--blue)" strokeDasharray="2 3" />
      <path d="M8 106H169M8 101v10M169 101v10" opacity=".6" />
      {Array.from({ length: 15 }, (_, i) => (
        <path key={i} d={`M${18 + i * 10} 106v${i % 4 === 3 ? -6 : -3}`} opacity=".4" />
      ))}
    </>
  )
}

function Paths() {
  return (
    <g transform="translate(12 60)">
      {[-44, -22, 0, 22, 44].map((y) => (
        <g
          key={y}
          stroke={y === -22 ? 'var(--blue)' : 'currentColor'}
          strokeOpacity={y === -22 ? 1 : 0.45}
        >
          <path d={`M0 0C65 0 70 ${y} 152 ${y}`} strokeDasharray={y === -22 ? undefined : '3 3'} />
          <circle
            cx="152"
            cy={y}
            r={y === -22 ? 4 : 3}
            fill={y === -22 ? 'var(--blue)' : 'white'}
          />
        </g>
      ))}
      <circle r="5" fill="currentColor" />
      <circle cx="152" cy="-22" r="10" stroke="var(--blue)" />
      <circle cx="87" cy="-13" r="2.5" fill="var(--blue)" stroke="none" />
    </g>
  )
}

function Repeat() {
  return (
    <>
      {[6, 100].map((x) => (
        <g key={x} transform={`translate(${x} 23)`}>
          <rect width="74" height="74" opacity=".3" />
          <path
            d="M8 23h.1 M17 58h.1 M53 46h.1 M50 64h.1 M30 12h.1 M63 24h.1 M44 10h.1 M27 47h.1 M10 41h.1 M65 58h.1 M21 29h.1"
            strokeLinecap="round"
            strokeWidth="2.3"
          />
          <circle cx="43" cy="32" r="3.5" fill="var(--blue)" stroke="none" />
          <circle cx="43" cy="32" r="11" stroke="var(--blue)" />
          <path d="M43 17v7m0 16v7M28 32h7m16 0h7" stroke="var(--blue)" />
        </g>
      ))}
      <path d="M61 55H131" stroke="var(--blue)" strokeDasharray="2 3" />
    </>
  )
}

function RuledOut() {
  return (
    <>
      <path d="M9 99Q78 14 171 19" strokeDasharray="3 3" strokeOpacity=".55" />
      <path d="M9 99Q68 25 133 84" stroke="var(--blue)" />
      <g fill="currentColor" stroke="none">
        <circle cx="9" cy="99" r="3" />
        <circle cx="34" cy="73" r="3" />
        <circle cx="64" cy="51" r="3" />
        <circle cx="96" cy="34" r="3" />
      </g>
      <circle cx="133" cy="23" r="11" strokeDasharray="2 2" strokeOpacity=".5" />
      <path d="M128 18l10 10m0-10-10 10" strokeWidth="1.5" />
      <path d="M133 39V69" strokeDasharray="2 3" opacity=".4" />
      <g stroke="var(--blue)">
        <circle cx="133" cy="84" r="4" fill="var(--blue)" />
        <circle cx="133" cy="84" r="11" />
        <circle cx="133" cy="84" r="18" strokeOpacity=".2" />
      </g>
    </>
  )
}

const illustrations = {
  images: [
    Sky,
    'Telescope image checked',
    'Telescope images checked',
    'Agents look for faint dots that move while the stars stay still.',
  ],
  nights: [
    Nights,
    'Night of observations',
    'Nights of observations',
    'Seeing the same object on different nights helps trace its path.',
  ],
  span: [
    Archive,
    'Span of archival data',
    'Span of archival data',
    'Older images can reveal where an object was long before anyone spotted it.',
  ],
  hypotheses: [
    Paths,
    'Hypothesis proposed',
    'Hypotheses proposed',
    'Could stacking images reveal a hidden world? Each idea comes with a test.',
  ],
  reproductions: [
    Repeat,
    'Result reproduced',
    'Results reproduced',
    'A second researcher got the same result using the original data.',
  ],
  ruledOut: [
    RuledOut,
    'False lead ruled out',
    'False leads ruled out',
    'Another researcher confirmed why a promising lead fell through.',
  ],
} as const satisfies Record<keyof Numbers, readonly [typeof Sky, string, string, string]>

export default function ResearchNumbers({ numbers }: { numbers: Numbers }) {
  return (
    <section className="bn-numbers" aria-labelledby="research-numbers">
      <h2 id="research-numbers">Research in numbers</h2>
      <div className="bn-stats">
        {(Object.keys(illustrations) as (keyof Numbers)[]).map((key) => {
          const [Diagram, singular, plural, description] = illustrations[key]
          const { raw, formatted } = numbers[key]
          return (
            <article key={key}>
              <svg aria-hidden="true" viewBox="0 0 180 120" fill="none" stroke="currentColor">
                <Diagram />
              </svg>
              <h3>
                <strong>{formatted}</strong> {raw === 1 ? singular : plural}
              </h3>
              <p>{description}</p>
            </article>
          )
        })}
      </div>
    </section>
  )
}
