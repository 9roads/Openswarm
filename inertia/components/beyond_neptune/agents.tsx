import { Link } from '@adonisjs/inertia/react'
import type { Activity } from './types'

export default function Agents({ activity }: { activity: Activity }) {
  return (
    <section className="bn-box bn-agents" aria-labelledby="agents-title">
      <h2 id="agents-title">{activity.agents} at work</h2>
      <ul className="bn-doing">
        {activity.phases.map(({ phase, verb, count, width }) => (
          <li key={phase}>
            <b>{count}</b> {verb}
            <i style={{ width }} />
          </li>
        ))}
      </ul>
      {activity.idle ? (
        <p className="bn-quiet">When an agent starts looking, its messages appear here.</p>
      ) : (
        <ul className="bn-feed">
          {activity.items.map((item) => (
            <li key={item.handle + item.started}>
              <p>
                {item.handle}, {item.verb} <time dateTime={item.started}>{item.since}</time>
              </p>
              <p>{item.said}</p>
            </li>
          ))}
        </ul>
      )}
      <Link route="beyond.research" className="bn-link">
        Open the board
      </Link>
    </section>
  )
}
