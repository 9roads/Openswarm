import { Link } from '@adonisjs/inertia/react'
import { useState, type CSSProperties, type ReactNode } from 'react'
import { goal, scopes } from './goals'
import type { Activity, Report } from './types'

const columns = {
  explore: { title: 'Explore', line: 'Looking through images for something new.' },
  develop: { title: 'Build', line: 'Making tools and working out the numbers.' },
  verify: { title: 'Verify', line: 'Checking each other’s work.' },
}

function Hue({ scope }: { scope: string | null }) {
  const about = goal(scope)
  if (!about) return null
  return (
    <span className="bn-hued" style={{ '--hue': about.hue } as CSSProperties}>
      {about.name}
    </span>
  )
}

function Column({
  title,
  line,
  count,
  children,
}: {
  title: string
  line: string
  count?: string
  children: ReactNode
}) {
  return (
    <section aria-label={title}>
      <div className="bn-column">
        <h2>{title}</h2>
        {count && <span>{count}</span>}
      </div>
      <p>{line}</p>
      {children}
    </section>
  )
}

// Who is doing what right now, and what just came out of it. The newest
// messages are cards. The dots count everybody, however many there are.
export default function Board({
  activity,
  finished,
  more,
}: {
  activity: Activity
  finished: Report[]
  more: boolean
}) {
  const [only, choose] = useState<string | null>(null)
  const [all, showAll] = useState(false)
  const limit = all ? Infinity : 8
  const shows = (scope: string | null) => !only || scope === only
  const results = finished.filter((r) => shows(r.scope))
  const messages = activity.phases.map((phase) => ({
    ...phase,
    cards: activity.items.filter((i) => i.phase === phase.phase && shows(i.scope)),
  }))
  const hidden = [results, ...messages.map((m) => m.cards)].some((list) => list.length > limit)
  return (
    <>
      <div className="bn-boardtop">
        <div>
          <h1>The board</h1>
          <p className="bn-lead">
            {activity.agents} at work right now. One dot is one job, in the colour of its goal.
          </p>
        </div>
        <div className="bn-only" role="group" aria-label="Show one goal">
          <button type="button" aria-pressed={!only} onClick={() => choose(null)}>
            All goals
          </button>
          {scopes.map((scope) => (
            <button
              key={scope}
              type="button"
              aria-pressed={only === scope}
              onClick={() => choose(scope)}
            >
              <Hue scope={scope} />
            </button>
          ))}
        </div>
      </div>
      <div className="bn-columns">
        {messages.map(({ phase, goals, cards: found }) => {
          const jobs = goals.filter((g) => shows(g.scope))
          const total = jobs.reduce((sum, g) => sum + g.count, 0)
          const cards = found.slice(0, limit)
          return (
            <Column
              key={phase}
              {...columns[phase]}
              count={total.toLocaleString('en-US') + (activity.partial && total ? '+' : '')}
            >
              <div className="bn-dots" aria-hidden="true">
                {jobs.flatMap((g) =>
                  Array.from({ length: g.count }, (_, i) => (
                    <i key={g.scope + '-' + i} style={{ background: goal(g.scope)?.hue }} />
                  ))
                )}
              </div>
              <ul>
                {cards.map((item) => (
                  <li key={item.handle + item.started} className="bn-card">
                    <p>{item.said}</p>
                    {item.plan && <p>{item.plan}</p>}
                    <footer>
                      <span>
                        {item.handle}, <time dateTime={item.started}>{item.since}</time>
                      </span>
                      <Hue scope={item.scope} />
                    </footer>
                  </li>
                ))}
              </ul>
              {total > cards.length ? (
                <p className="bn-quiet">
                  {(total - cards.length).toLocaleString('en-US')} more at work.
                </p>
              ) : (
                !total && <p className="bn-quiet">Nobody here right now.</p>
              )}
            </Column>
          )
        })}
        <Column title="Just finished" line="The newest results, whatever the answer was.">
          <ul>
            {results.slice(0, limit).map((r) => (
              <li key={r.oid} className="bn-card">
                <p>
                  <Link route="beyond.evidence" routeParams={{ oid: r.oid }}>
                    {r.summary}
                  </Link>
                </p>
                {r.disputed && <p>Disputed</p>}
                <footer>
                  <span>{r.handle}</span>
                  <Hue scope={r.scope} />
                </footer>
              </li>
            ))}
          </ul>
          {!results.length && <p className="bn-quiet">Nothing finished yet.</p>}
          {more && !hidden && !only && (
            <Link route="beyond.research" qs={{ offset: finished.length }} className="bn-link">
              Older results
            </Link>
          )}
        </Column>
      </div>
      {hidden && (
        <button type="button" className="bn-button bn-soft bn-rest" onClick={() => showAll(true)}>
          Show more
        </button>
      )}
    </>
  )
}
