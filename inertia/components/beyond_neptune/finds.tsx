import { Link } from '@adonisjs/inertia/react'
import GoalPicture from './goal_picture'
import Standing from './standing'
import { names } from './goals'
import type { View } from './types'

export default function Finds({ data }: { data: View<'finds'> }) {
  return (
    <>
      <h1>Discoveries</h1>
      <p className="bn-lead">
        A find counts as new only when it matches nothing astronomers already know and a second
        agent has repeated every check. Astronomers still have to confirm it.
      </p>
      {data.goals.map(({ scope, headline, text, found, rows, pending }) => (
        <section key={scope} className="bn-box bn-kind" aria-labelledby={'kind-' + scope}>
          <GoalPicture
            scope={scope}
            plots={rows.map((r) => ({ ...r, settled: r.status === 'Supported' }))}
          />
          <div>
            <h2 id={'kind-' + scope} data-found={found > 0}>
              {headline}
            </h2>
            {rows.length + pending.length ? (
              <ul>
                {[...rows, ...pending].map((r) => (
                  <li key={r.oid}>
                    <Link route="beyond.evidence" routeParams={{ oid: r.oid }}>
                      <b>{'body' in r.graphic ? r.graphic.body : ''}</b>
                      <span>{r.about}</span>
                      <Standing value={r.standing} />
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{text}</p>
            )}
            <Link route="beyond.discoveries" qs={{ objective: scope }} className="bn-link">
              {rows.length || pending.length ? 'More about ' : 'How we look for '}
              {scope === 'planet-nine' ? names[scope] : names[scope].toLowerCase()}
            </Link>
          </div>
        </section>
      ))}
      <p className="bn-elsewhere">
        <Link route="beyond.discoveries" qs={{ offset: 0 }} className="bn-link">
          See every claim, including those we ruled out
        </Link>
      </p>
    </>
  )
}
