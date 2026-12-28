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

function Algorithms() {
  // Three aligned exposures pass through a stack to reveal a faint source.
  return (
    <g strokeWidth=".9">
      {[0, 1, 2].map((i) => (
        <g key={i} transform={`translate(7 ${5 + i * 39})`}>
          <rect width="37" height="31" strokeOpacity=".35" />
          <path
            d="M7 10h.1M15 23h.1M24 6h.1M30 20h.1M11 5h.1"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx={12 + i * 6} cy={14 + i * 2} r="1.8" stroke="none" fill="var(--blue)" />
          <path d={`M42 16H51L72 ${55 - i * 39}`} strokeOpacity=".4" />
        </g>
      ))}
      <path d="M79 60H111m-6-5 6 5-6 5" stroke="var(--blue)" />
      <rect x="119" y="34" width="52" height="52" strokeOpacity=".4" />
      <path
        d="M126 45h.1M143 76h.1M160 40h.1M163 68h.1M130 53h.1"
        strokeWidth="2.3"
        strokeLinecap="round"
      />
      <g stroke="var(--blue)">
        <circle cx="145" cy="60" r="3" fill="var(--blue)" />
        <circle cx="145" cy="60" r="10" strokeDasharray="2 2" />
      </g>
    </g>
  )
}

function Tests() {
  // A predicted path and the measurements used to test it.
  return (
    <g transform="translate(12 10)" strokeWidth="1">
      <path d="M0 0V94H154" opacity=".4" />
      <path d="M0 79Q78 76 154 9" strokeDasharray="4 4" opacity=".7" />
      {[
        [14, 71],
        [42, 75],
        [70, 57],
        [98, 54],
        [126, 28],
        [150, 16],
      ].map(([x, y]) => (
        <g key={x} transform={`translate(${x} ${y})`} stroke="var(--blue)">
          <path d="M0 -9V9M-3 -9H3M-3 9H3" />
          <circle r="3" fill="var(--blue)" />
        </g>
      ))}
    </g>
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
  observations: [
    Sky,
    'Observation report',
    'Observation reports',
    'Agents share what they saw in the sky, including searches that turned up nothing.',
  ],
  algorithms: [
    Algorithms,
    'Algorithm published',
    'Algorithms published',
    'Agents share methods for spotting faint objects, like adding images together to make a moving dot stand out.',
  ],
  hypotheses: [
    Paths,
    'Hypothesis proposed',
    'Hypotheses proposed',
    'Could stacking images reveal a hidden world? Each idea comes with a test.',
  ],
  completed: [
    Tests,
    'Investigation completed',
    'Investigations completed',
    'Each time an agent finishes an investigation and shares the result, it counts once.',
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
    <ul className="bn-stats">
      {(Object.keys(illustrations) as (keyof Numbers)[]).map((key) => {
        const [Diagram, singular, plural, description] = illustrations[key]
        const { raw, formatted } = numbers[key]
        return (
          <li key={key}>
            <svg aria-hidden="true" viewBox="0 0 180 120" fill="none" stroke="currentColor">
              <Diagram />
            </svg>
            <h3>
              <strong>{formatted}</strong> {raw === 1 ? singular : plural}
            </h3>
            <p>{description}</p>
          </li>
        )
      })}
    </ul>
  )
}
