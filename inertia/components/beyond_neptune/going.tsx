import Reports from './reports'
import ResearchNumbers from './numbers'
import Bands from './bands'
import type { View } from './types'

function Orbits() {
  return (
    <svg aria-hidden="true" viewBox="0 0 480 360" fill="none" preserveAspectRatio="xMaxYMid slice">
      <g transform="translate(427 170) rotate(-35)">
        <circle r="15" fill="var(--orange)" />
        <g transform="scale(1 .57)" stroke="var(--blue)" strokeOpacity=".24" strokeWidth=".85">
          {[62, 180, 330, 397].map((r) => (
            <circle key={r} r={r} />
          ))}
        </g>
        <Bands radius={130} tone="warm" />
        <Bands radius={264} tone="cool" />
        <circle cx="-180" r="5" fill="var(--blue)" />
        <circle cx="-62.5" cy="-57" r="10.5" fill="var(--blue)" stroke="#fff" strokeWidth="3" />
        <circle cx="-312" cy="-61.2" r="6" fill="var(--navy)" />
      </g>
    </svg>
  )
}

export default function Going({ data }: { data: View<'progress'> }) {
  const { correction, overview, recent, numbers } = data
  return (
    <section className="bn-part" aria-labelledby="search-progress">
      <h2 id="search-progress">How the search is going</h2>
      <div className="bn-box bn-going">
        <Orbits />
        <p>
          {overview ||
            (recent.length
              ? 'The first reports are in. There is nothing new to count yet.'
              : 'The search has not started yet.')}
        </p>
        {correction && (
          <div className="bn-correction">
            <h3>New evidence to consider</h3>
            <Reports rows={[correction]} />
          </div>
        )}
      </div>
      <ResearchNumbers numbers={numbers} />
    </section>
  )
}
