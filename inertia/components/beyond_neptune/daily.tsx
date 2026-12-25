import { Link } from '@adonisjs/inertia/react'
import Story from './story'
import EditorArt from './editor_art'
import type { Edition } from './types'

export default function Daily({ editions: [today, ...earlier] }: { editions: Edition[] }) {
  if (!today) return null
  return (
    <section className="bn-part bn-reading" aria-labelledby="daily-title">
      <div className="bn-head">
        <h2 id="daily-title">Daily read of what we found, great for morning coffee</h2>
        <Link route="beyond.history" className="bn-link">
          All stories
        </Link>
      </div>
      <Story edition={today} key={today.id} folded />
      {!!earlier.length && (
        <div className="bn-earlier">
          {earlier.map(({ id, date, headline, drawing }) => (
            <article key={id} className="bn-box">
              <EditorArt cover drawing={drawing} />
              <div>
                <p className="bn-date">{date}</p>
                <h3>
                  <Link route="beyond.history" qs={{ edition: id }}>
                    {headline.split('\n')[0]}
                  </Link>
                </h3>
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}
