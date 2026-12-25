import { useId, useState } from 'react'
import EditorArt from './editor_art'
import type { Edition } from './types'

// One day of the search as a short article. On the overview it unfolds in place.
export default function Story({ edition, folded }: { edition: Edition; folded?: boolean }) {
  const [open, toggle] = useState(!folded)
  const more = useId()
  const [headline, dek] = edition.headline.split('\n')
  const Heading = folded ? 'h3' : 'h2'
  const Part = folded ? 'h4' : 'h3'
  return (
    <article className="bn-box bn-story">
      <EditorArt cover drawing={edition.drawing} />
      <div>
        <p className="bn-date">{edition.date}</p>
        <Heading>{headline}</Heading>
        {dek && <p className="bn-dek">{dek}</p>}
        <div className="bn-unfold" id={more} data-open={open}>
          <div>
            {edition.items.map((item) => (
              <section key={item.title}>
                <Part>{item.title}</Part>
                <p>{item.description}</p>
              </section>
            ))}
          </div>
        </div>
        {folded && (
          <button
            type="button"
            className="bn-button bn-soft"
            aria-expanded={open}
            aria-controls={more}
            onClick={() => toggle(!open)}
          >
            {open ? 'Show less' : 'Read more'}
          </button>
        )}
      </div>
    </article>
  )
}
