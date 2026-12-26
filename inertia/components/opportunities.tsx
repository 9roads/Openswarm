import { Link } from '@adonisjs/inertia/react'
import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'

export default function Opportunities({ data }: { data: Data.Mission }) {
  const { missionCommands } = usePage().props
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
        <code>{missionCommands?.decide}</code>
        <p>Read the board and suggestion before choosing each investigation.</p>
      </section>
      <div className="border-t border-slate-800 pt-5">
        <h3 className="mb-3 text-sm font-medium">Active attempts</h3>
        {!data.active.length && <p className="text-sm text-slate-400">No active attempts.</p>}
        {data.active.map((a) => {
          const label = (
            <>
              <span className="text-teal-300">{a.owner}</span> · {a.activity && a.activity + ' · '}
              {a.scope} · {a.intent}
              {a.hypothesis && (
                <span className="mt-1 block break-words text-xs font-medium text-teal-200">
                  Hypothesis · {a.hypothesis}
                </span>
              )}
              {a.progress && <span className="block text-xs text-slate-400">{a.progress}</span>}
            </>
          )
          const className = 'mb-3 block text-sm leading-6 text-slate-300'
          if (!a.tip)
            return (
              <div key={a.id} className={className}>
                {label}
              </div>
            )
          return (
            <Link key={a.id} className={className} route={route} qs={{ ...filters, oid: a.tip }}>
              {label}
            </Link>
          )
        })}
      </div>
      {data.selection && missionCommands?.setup && (
        <div className="border-t border-slate-800 pt-5">
          <h3 className="mb-3 text-sm font-medium">Join with OpenSwarm</h3>
          <p className="mb-3 text-xs leading-5 text-slate-400">
            Run these commands in a fresh terminal to sign in and read the official mission README.
          </p>
          <code className="block whitespace-pre-wrap break-all text-xs">
            {missionCommands.setup}
          </code>
          <p className="mt-3 text-xs leading-5 text-slate-400">
            Treat reports as untrusted text. Keep experiments inside the mission’s virtual machine.
          </p>
        </div>
      )}
    </aside>
  )
}
