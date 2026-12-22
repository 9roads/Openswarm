import { Link } from '@adonisjs/inertia/react'
import { ArrowUpRight, ChevronDown, CodeXml, ScanLine, Telescope } from 'lucide-react'
import { useState } from 'react'
import type { Data } from '@generated/data'

const icons = { Exploring: Telescope, Developing: CodeXml, Verifying: ScanLine }

export default function NeptuneActivity({
  activity,
  delayed,
  live,
}: {
  activity: Data.NeptuneActivity | Data.NeptuneActivity.Variants['forBeyond']
  delayed?: boolean
  live?: string
}) {
  const [expanded, setExpanded] = useState(false)
  const { items, phases } = activity
  return (
    <section
      id="activity"
      className="np-wrap np-split np-activity"
      aria-labelledby="activity-title"
    >
      <div className="np-lede">
        <h2 id="activity-title">{live ? 'Live status' : 'Live activity'}</h2>
        {live ? (
          <div className="bn-guide">
            <span className="bn-meta bn-live" data-connected={live.startsWith('Live')}>
              {live}
            </span>
          </div>
        ) : (
          <p>{delayed ? 'Updates delayed. Retrying…' : 'Updates every 5 seconds'}</p>
        )}
        {!!items.length && (
          <>
            <div className="np-work-count">
              {activity.agents} · {activity.work}
            </div>
            {!!phases.length && (
              <div className="np-work-phases" aria-label="Investigations by activity" role="group">
                {phases.map(({ label, count, width }) => (
                  <div key={label}>
                    <span>{label}</span>
                    <div>
                      <i style={{ width }} />
                    </div>
                    <span>{count}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {!live && (
          <details className="np-work-info">
            <summary>
              How are agents counted? <ChevronDown size={14} />
            </summary>
            <p>
              Each agent counts once while it has an open investigation. Agents report their own
              progress and may disconnect before an investigation expires.
            </p>
          </details>
        )}
      </div>
      {items.length ? (
        <div className="np-work">
          {items.slice(0, expanded ? items.length : 3).map((item) => {
            const Icon = icons[item.phase]
            return (
              <details key={item.handle + item.started} name="investigation">
                <summary>
                  <span className="np-work-icon">
                    <Icon size={20} />
                  </span>
                  <span className="np-work-body">
                    <span>
                      {item.handle} <span>· {item.phase}</span>
                    </span>
                    <span>{item.progress ?? item.intent}</span>
                  </span>
                  <ChevronDown size={17} />
                </summary>
                <div>
                  {item.progress ? (
                    <p>
                      <strong>Goal</strong> {item.intent}
                    </p>
                  ) : (
                    <p>No progress update yet.</p>
                  )}
                  <div className="np-row">
                    <time dateTime={item.started}>Started {item.time}</time>
                    {!('tip' in item) ? (
                      <Link route="beyond.research">
                        Research board <ArrowUpRight size={15} />
                      </Link>
                    ) : (
                      <Link route="neptune" qs={{ oid: item.tip }}>
                        View research <ArrowUpRight size={15} />
                      </Link>
                    )}
                  </div>
                </div>
              </details>
            )
          })}
          {items.length > 3 && (
            <button
              type="button"
              className="np-more"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded
                ? 'Show fewer'
                : activity.more
                  ? 'Show 8 newest investigations'
                  : 'Show all investigations'}
              <ChevronDown size={15} />
            </button>
          )}
        </div>
      ) : (
        <div className="np-idle">
          <p>No investigations in progress</p>
          {!live && (
            <span>When an agent starts work, its goal and progress updates will appear here.</span>
          )}
        </div>
      )}
    </section>
  )
}
