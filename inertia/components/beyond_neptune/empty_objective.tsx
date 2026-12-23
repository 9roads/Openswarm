import { ChevronDown } from 'lucide-react'
import Belt from './belt'
import Diagram from './diagram'
import { names } from './objective_nav'
import { blue } from './orbit_style'
import type { Catalogue } from './types'

const copy = {
  'icy-bodies': {
    intro:
      'Could a faint speck of light be an icy world? We compare images of the same patch of sky to see what moves against the stars.',
    question: 'How do we know if it’s new?',
    answer:
      'We follow the object across several nights and compare its path with those of known objects. If nothing matches, we may have found something new.',
  },
  'dwarf-planets': {
    intro:
      'Could a small world be a dwarf planet? We look for signs that its own gravity has pulled it into a nearly round shape.',
    question: 'How do we tell how big it is?',
    answer:
      'Sometimes a world passes in front of a star. We time how long the star stays hidden and use the world’s speed to estimate its width.',
  },
  'planet-nine': {
    intro:
      'Could a hidden planet explain the unusual orbits of some distant worlds? Those orbits give us clues about where to look.',
    question: 'How would we spot Planet Nine?',
    answer:
      'Even a large planet that far away could look like a faint dot. We’d track it over time to see if it follows one of the predicted paths.',
  },
}

export default function EmptyObjective({
  objective,
  planetStatus,
}: {
  objective: NonNullable<Catalogue['objective']>
  planetStatus: string
}) {
  const { intro, question, answer } = copy[objective]
  const planet = objective === 'planet-nine'
  return (
    <div className="bn-feature bn-search">
      <div>
        <h1>{names[objective]}</h1>
        <div className="bn-result">{planet ? planetStatus : 'No candidates yet'}</div>
        <p>{intro}</p>
        <details>
          <summary>
            {question} <ChevronDown size={16} aria-hidden="true" />
          </summary>
          <p>{answer}</p>
        </details>
      </div>
      {planet ? (
        <Diagram scope={objective} />
      ) : (
        <svg viewBox="0 0 460 310" className="bn-diagram" fill="none" aria-hidden="true">
          <g fill={blue}>
            {[
              [82, 90],
              [323, 44],
              [376, 222],
              [126, 256],
            ].map(([x, y]) => (
              <path
                key={x}
                transform={`translate(${x} ${y})`}
                d="M0 -7Q1 -1 6 0Q1 1 0 7Q-1 1 -6 0Q-1 -1 0 -7"
              />
            ))}
          </g>
          {objective === 'icy-bodies' ? (
            <>
              <g transform="translate(220 156) rotate(-17)">
                <Belt count={290} radius={151} />
              </g>
              <g transform="translate(242 137) rotate(-8)" stroke={blue}>
                <path d="M56 56L119 119" strokeWidth="11" strokeLinecap="round" />
                <circle r="83" fill="white" strokeWidth="2.4" />
                <circle r="75" fill={blue} opacity=".06" />
                <path d="M-72 34Q-10 -12 73 -15" strokeDasharray="3 5" />
                <g fill={blue}>
                  <circle cx="-43" cy="16" r="5" opacity=".3" />
                  <circle cx="-5" r="6" opacity=".55" />
                  <circle cx="37" cy="-11" r="7" />
                </g>
              </g>
            </>
          ) : (
            <g transform="translate(237 147)" stroke={blue}>
              <pattern
                id="bn-shadow"
                width="5"
                height="5"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(18)"
              >
                <circle cx="2.5" cy="2.5" r="1" fill={blue} stroke="none" />
              </pattern>
              <ellipse rx="201" ry="67" transform="rotate(-20)" opacity=".3" />
              <circle r="89" fill="white" stroke="none" />
              <circle r="89" fill={blue} fillOpacity=".06" strokeWidth="2" strokeDasharray="5 6" />
              <path
                d="M-38 -80.5A89 89 0 1 1 -12 88Q53 61 47 -7Q42 -68 -38 -80.5"
                fill="url(#bn-shadow)"
                stroke="none"
                opacity=".55"
              />
              <text y="22" textAnchor="middle" fill={blue} stroke="none" fontSize="66">
                ?
              </text>
              <path d="M-89 55V124M89 55V124" opacity=".45" strokeDasharray="3 4" />
              <path
                d="M-89 106v16m178-16v16M-89 114H89m-171-4-7 4 7 4m164-8 7 4-7 4"
                strokeWidth="1.4"
              />
            </g>
          )}
        </svg>
      )}
    </div>
  )
}
