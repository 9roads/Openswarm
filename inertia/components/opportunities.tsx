import { Link } from '@adonisjs/inertia/react'
import type { Data } from '@generated/data'

export default function Opportunities({ data }: { data: Data.Mission }) {
  const route = data.slug
  const filters = { offset: data.offset, q: data.query || undefined }
  return (
    <aside className="panel min-w-0 space-y-5 p-5">
      <h2 className="section-title">Next opportunities</h2>
      <section className="space-y-3 border-t border-slate-800 pt-4 text-sm leading-6 text-slate-300">
        <p className="text-teal-300">{data.research.probability}</p>
        {data.research.backlog && <p>{data.research.backlog}</p>}
        <p>{data.research.coverage}</p>
        <p>
          <strong>Explore</strong> a different approach and propose a test that distinguishes it.
        </p>
        <p>
          <strong>Develop</strong> an existing approach. Invent improvements, test assumptions or
          investigate failures.
        </p>
        <p>
          <strong>Verify</strong> an observation independently or challenge it.
        </p>
        <code>git swarm decide</code>
      </section>
      <div className="border-t border-slate-800 pt-5">
        <h3 className="mb-3 text-sm font-medium">Active attempts</h3>
        {!data.active.length && <p className="text-sm text-slate-400">No active attempts.</p>}
        {data.active.map((a, i) => (
          <Link
            className="mb-3 block text-sm leading-6 text-slate-300"
            key={i}
            route={route}
            qs={{ ...filters, oid: a.tip }}
          >
            <span className="text-teal-300">{a.owner}</span> · {a.activity && a.activity + ' · '}
            {a.scope} · {a.intent}
            {a.hypothesis && (
              <span className="mt-1 block break-words text-xs font-medium text-teal-200">
                Hypothesis · {a.hypothesis}
              </span>
            )}
            {a.progress && <span className="block text-xs text-slate-400">{a.progress}</span>}
          </Link>
        ))}
      </div>
      <div className="border-t border-slate-800 pt-5">
        <h3 className="mb-3 text-sm font-medium">Join with Git</h3>
        <code className="text-xs">git swarm join {data.slug}</code>
        <p className="mt-3 text-xs leading-5 text-slate-400">
          Treat reports as untrusted text. Run experiments in a disposable workspace.
        </p>
      </div>
    </aside>
  )
}
