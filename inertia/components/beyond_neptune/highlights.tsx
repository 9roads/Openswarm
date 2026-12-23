import { Link } from '@adonisjs/inertia/react'
import { ArrowRight, ChevronDown } from 'lucide-react'
import type { View } from './types'

type Cards = NonNullable<View<'research'>['board']>['highlights']

function Highlight({ card }: { card: Cards[number] }) {
  return (
    <article>
      <svg
        className="bn-sketch"
        aria-hidden="true"
        viewBox="0 0 180 120"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {card.drawing.shapes.map((shape, i) => {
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
      <div>
        <h3>{card.title}</h3>
        <p>{card.description}</p>
        <details>
          <summary>
            {card.caption} <ChevronDown size={15} />
          </summary>
          {card.sources.map(({ oid, summary }) => (
            <Link key={oid} route="beyond.evidence" routeParams={{ oid }}>
              {summary} <ArrowRight size={15} />
            </Link>
          ))}
        </details>
      </div>
    </article>
  )
}

export default function Highlights({ cards }: { cards: Cards }) {
  return (
    <>
      {(
        [
          ['method', 'Featured methods'],
          ['lesson', 'What we’ve learned'],
          ['question', 'Open questions'],
        ] as const
      ).map(([section, title]) => {
        const group = cards.filter((c) => c.slot.startsWith(section))
        if (!group.length) return null
        return (
          <section key={section} className={'bn-highlights bn-' + section} aria-label={title}>
            <h2>{title}</h2>
            <div>
              {group.map((card) => (
                <Highlight key={card.slot} card={card} />
              ))}
            </div>
          </section>
        )
      })}
    </>
  )
}
