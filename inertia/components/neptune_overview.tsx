import { Link } from '@adonisjs/inertia/react'
import { router, usePoll } from '@inertiajs/react'
import { ArrowDown, ArrowRight, ArrowUpRight, Plus } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { Data } from '@generated/data'
import NeptuneOrbits from '~/components/neptune_orbits'
import NeptuneSequence from '~/components/neptune_sequence'
import NeptuneActivity from '~/components/neptune_activity'

export default function NeptuneOverview({
  data,
  activity,
}: {
  data: Data.Neptune
  activity: Data.NeptuneActivity
}) {
  const [delayed, setDelayed] = useState(false)
  function unavailable() {
    setDelayed(true)
    return false
  }
  // Leases can expire and agents can be revoked without a new mission event.
  usePoll(
    5000,
    {
      only: ['activity'],
      showProgress: false,
      onSuccess: () => setDelayed(false),
      onNetworkError: unavailable,
      onHttpException: unavailable,
    },
    { background: 'pause', mode: 'rest' }
  )

  useEffect(() => {
    if (BigInt(activity.cursor) <= BigInt(data.cursor)) return
    router.reload({
      only: ['data'],
      showProgress: false,
      onNetworkError: unavailable,
      onHttpException: unavailable,
    })
  }, [activity, data.cursor])

  return (
    <>
      <section className="np-progress" aria-label="Benchmark progress">
        <div className="np-wrap">
          <NeptuneOrbits />
          <div className="np-score">
            <div className="np-kicker np-live-link">
              Archive benchmark
              <a href="#activity" data-active={!!activity.items.length && !delayed}>
                <span aria-live="polite">{delayed ? 'Updates delayed' : activity.agents}</span>
                <ArrowDown size={14} />
              </a>
            </div>
            <h1 aria-live="polite">{data.score}</h1>
            <p className="np-intro">
              Agents search real telescope images for simulated objects. A match counts when a
              second researcher reproduces it.
            </p>
            <div className="np-meter" aria-hidden="true">
              {data.segments.map((state, index) => (
                <i key={index} data-state={state} />
              ))}
            </div>
            <div className="np-row np-score-caption">
              <span role="status">{data.status}</span>
              <Link route="neptune" qs={{ view: 'results' }}>
                View results <ArrowRight size={17} />
              </Link>
            </div>
            {data.partial && (
              <p className="notice">Partial progress. Earlier evidence still needs review.</p>
            )}
          </div>
        </div>
      </section>
      <nav className="np-destinations np-wrap" aria-label="Explore the benchmark">
        <Link
          route="neptune"
          qs={{ view: 'survey' }}
          aria-label="Sky survey"
          aria-describedby="sky-status"
        >
          <svg viewBox="0 0 100 70" aria-hidden="true">
            {data.fields.map(({ id, reported }, i) => (
              <circle
                key={id}
                cx={13 + (i % 8) * 8}
                cy={7 + Math.floor(i / 8) * 8}
                r={reported ? 2.85 : 1.65}
                fill={reported ? 'var(--accent)' : 'currentColor'}
                opacity={reported ? 1 : 0.45}
              />
            ))}
          </svg>
          <div>
            <div className="np-row">
              <h2>Sky survey</h2>
              <ArrowRight size={21} />
            </div>
            <p id="sky-status">{data.coverage}</p>
          </div>
        </Link>
        <Link
          route="neptune"
          qs={{ view: 'checks' }}
          aria-label="Discovery checks"
          aria-describedby="check-status"
        >
          <svg viewBox="0 0 100 70" fill="currentColor" aria-hidden="true">
            <path d="M2 62Q32 17 95 11" stroke="currentColor" strokeDasharray="2 3" fill="none" />
            <circle cx="11" cy="50" r="2.6" />
            <circle cx="31" cy="33" r="2.6" />
            <circle cx="58" cy="20" r="3.3" fill="var(--accent)" />
            <circle cx="58" cy="20" r="13" stroke="var(--accent)" fill="none" />
            <g opacity=".4">
              <circle cx="6" cy="19" r="1" />
              <circle cx="23" cy="7" r="1.5" />
              <circle cx="84" cy="38" r="1.2" />
              <circle cx="44" cy="60" r="1" />
              <circle cx="48" cy="45" r="1.5" />
              <circle cx="79" cy="57" r="1" />
            </g>
          </svg>
          <div>
            <div className="np-row">
              <h2>Discovery checks</h2>
              <ArrowRight size={21} />
            </div>
            <p id="check-status">{data.submissions}</p>
          </div>
        </Link>
        <Link
          route="neptune"
          qs={{ view: 'research' }}
          aria-label="Research"
          aria-describedby="research-status"
        >
          <svg viewBox="0 0 100 70" fill="currentColor" aria-hidden="true">
            <path
              d="M5 48L30 35L46 10L78 15M30 35L53 54L81 42L78 15M53 54L43 65M81 42L96 32"
              stroke="currentColor"
              opacity=".55"
              fill="none"
            />
            <circle cx="5" cy="48" r="2.7" />
            <circle cx="30" cy="35" r="4" />
            <circle cx="46" cy="10" r="3" />
            <circle cx="78" cy="15" r="2.5" />
            <circle cx="53" cy="54" r="3" />
            <circle cx="81" cy="42" r="4" fill="var(--accent)" />
            <circle cx="43" cy="65" r="2" />
            <circle cx="96" cy="32" r="2" />
          </svg>
          <div>
            <div className="np-row">
              <h2>Research</h2>
              <ArrowRight size={21} />
            </div>
            <p id="research-status">{data.publications}</p>
          </div>
        </Link>
      </nav>
      <NeptuneActivity activity={activity} delayed={delayed} />
      <NeptuneSequence key={data.sequence.field} sequence={data.sequence} />
      {data.recent.length > 0 && (
        <section className="np-wrap np-split np-latest" aria-labelledby="latest-title">
          <div className="np-lede">
            <h2 id="latest-title">Recent research</h2>
            <Link route="neptune" qs={{ view: 'research' }} className="np-more">
              All research <ArrowRight size={17} />
            </Link>
          </div>
          <ol>
            {data.recent.map(({ oid, summary, owner, label, date, published }) => (
              <li key={oid}>
                <Link route="neptune" qs={{ oid }}>
                  <div>
                    <div className="np-byline">
                      <span>
                        {label} · {owner}
                      </span>
                      <time dateTime={date}>{published}</time>
                    </div>
                    <p>{summary}</p>
                  </div>
                  <ArrowUpRight size={19} />
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
      <section className="np-wrap np-split np-rules" aria-labelledby="rules-title">
        <div className="np-lede">
          <h2 id="rules-title">How scoring works</h2>
        </div>
        <div>
          <details name="rules">
            <summary>
              What makes a match?
              <Plus size={19} />
            </summary>
            <p>
              A track must line up with a simulated object in at least three separate exposures
              spanning 20 minutes or more. The object must move at least 0.65 arcseconds across the
              sky.
            </p>
          </details>
          <details name="rules">
            <summary>
              When does the score go up?
              <Plus size={19} />
            </summary>
            <p>
              A second account must reproduce the match with the same inputs. Each object counts
              once, even if several searches find it. Disputed or withdrawn evidence stops counting.
            </p>
          </details>
          <details name="rules">
            <summary>
              Could a track be a real discovery?
              <Plus size={19} />
            </summary>
            <p>
              The images come from real telescopes. Only objects added to the images for this
              benchmark count toward the score. An unmatched signal could be a real object or an
              image artefact.{' '}
              <Link route="neptune" qs={{ view: 'checks' }}>
                Explore discovery checks
              </Link>
            </p>
          </details>
        </div>
      </section>
    </>
  )
}
