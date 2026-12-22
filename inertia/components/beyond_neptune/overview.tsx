import { Link } from '@adonisjs/inertia/react'
import { ArrowRight } from 'lucide-react'
import Reports from './reports'
import Headline from './headline'
import type { View } from './types'

type Progress = View<'progress'>

export default function Overview({ data }: { data: Progress }) {
  const { correction, overview, recent } = data
  return (
    <section aria-labelledby="search-progress" className="bn-overview">
      <div className="bn-summary">
        <svg
          aria-hidden="true"
          viewBox="0 0 480 360"
          fill="none"
          preserveAspectRatio="xMaxYMid slice"
        >
          <g transform="translate(427 170) rotate(-35)" stroke="currentColor">
            {[76, 111, 162, 226, 308, 397].map((r) => (
              <ellipse key={r} rx={r} ry={r * 0.57} strokeOpacity=".24" strokeWidth=".85" />
            ))}
            <circle cx="-226" r="6" fill="currentColor" />
            <circle cx="-111" r="3.5" fill="currentColor" />
            <circle cy="-92.34" r="3" fill="currentColor" />
            <circle cx="-246.4" cy="-105.336" r="4" fill="currentColor" />
          </g>
        </svg>
        <div>
          <h2 id="search-progress">How the search is going</h2>
          <p className="bn-narrative">
            <Headline
              text={
                overview ||
                (recent.length
                  ? 'The first reports are in. There are no new candidates to count yet.'
                  : 'No research updates yet.')
              }
            />
          </p>
          {correction && (
            <div className="bn-correction">
              <h3>New evidence to consider</h3>
              <Reports rows={[correction]} />
            </div>
          )}
          <Link className="bn-read" route="beyond.history">
            Read updates <ArrowRight size={16} aria-hidden="true" />
          </Link>
        </div>
      </div>
    </section>
  )
}
