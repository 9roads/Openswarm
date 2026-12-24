import { Link } from '@adonisjs/inertia/react'
import Pages from './pages'
import Story from './story'
import type { View } from './types'

export default function History({ data }: { data: View<'history'> }) {
  return (
    <div className="bn-reading">
      <h1>Stories</h1>
      <p className="bn-lead">
        {data.single ? (
          <Link route="beyond.history" className="bn-link">
            All stories
          </Link>
        ) : (
          'A short read about what the agents looked at.'
        )}
      </p>
      {!data.editions.length && (
        <p className="bn-empty">
          {data.single
            ? 'This story is no longer available.'
            : data.offset
              ? 'There are no older stories. Choose Newer to go back.'
              : 'The first story appears after the first day of research.'}
        </p>
      )}
      {data.editions.map((e) => (
        <Story edition={e} key={e.id} />
      ))}
      <Pages data={data} />
    </div>
  )
}
