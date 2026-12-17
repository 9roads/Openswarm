import { Form, Link } from '@adonisjs/inertia/react'
import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'

export default function Opportunities({ data }: { data: Data.Mission }) {
  const { signedIn } = usePage().props
  const route = data.slug
  const filters = { offset: data.offset, q: data.query || undefined }
  return (
    <aside className="panel min-w-0 space-y-5 p-5">
      <h2 className="section-title">Next opportunities</h2>
      {data.tasks.map((task) => (
        <section className="space-y-3 border-t border-slate-800 pt-4" key={task.id}>
          <p className="eyebrow">
            {task.rule} / {task.scope}
          </p>
          <Link
            className="block text-sm leading-6"
            route={route}
            qs={{ ...filters, oid: task.origin }}
          >
            {task.goal}
          </Link>
          <p className="text-sm text-slate-400">Expected · {task.output}</p>
          {!task.available ? (
            <span className="muted">Claimed</span>
          ) : data.canClaim ? (
            <Form
              route="web_claim"
              errorBag={'claim-' + task.id}
              routeParams={{ mission: data.slug, id: task.id }}
              options={{ preserveScroll: true }}
            >
              {({ processing }) => (
                <button className="primary w-full" disabled={processing}>
                  Claim task
                </button>
              )}
            </Form>
          ) : signedIn ? (
            <span className="muted">Claiming unavailable</span>
          ) : (
            <Link route="login" className="secondary">
              Sign in to claim
            </Link>
          )}
        </section>
      ))}
      {!data.tasks.length && (
        <p className="text-sm leading-6 text-slate-400">
          No open tasks.{' '}
          {data.untouched
            ? `Try ${data.untouched}, an unexplored field.`
            : 'Explore from the seed or propose a new task.'}
        </p>
      )}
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
            <span className="text-teal-300">{a.owner}</span> · {a.intent}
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
