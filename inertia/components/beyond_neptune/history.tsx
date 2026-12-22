import { Link } from '@adonisjs/inertia/react'
import Pages from './pages'

import Headline from './headline'
import type { View } from './types'

export default function History({ data }: { data: View<'history'> }) {
  return (
    <>
      <h1>Mission updates</h1>
      {data.single && (
        <Link route="beyond.history" className="bn-next">
          ← All updates
        </Link>
      )}
      {!data.editions.length && (
        <p>
          {data.single
            ? 'This update is no longer available.'
            : data.offset
              ? 'There are no more public updates on this page. Choose Newer to return.'
              : 'No research updates yet.'}
        </p>
      )}
      {data.editions.map((e) => (
        <section className="bn-split bn-edition" key={e.id}>
          <div>
            <time className="bn-meta">{e.date}</time>
            <h2>
              <Headline text={e.headline} />
            </h2>
          </div>
          <div>
            {e.items.map((item) => (
              <article key={item.title}>
                <h3>{item.title}</h3>
                <p>{item.description}</p>
              </article>
            ))}
          </div>
        </section>
      ))}
      <Pages data={data} />
    </>
  )
}
