import { Form, Link } from '@adonisjs/inertia/react'
import useChanges from '~/hooks/use_changes'
import type { Data } from '@generated/data'

export default function ResultList({ data, view }: { data: Data.Mission; view?: string }) {
  useChanges(data.slug, data.cursor)
  const route = data.slug
  return (
    <aside className="panel min-w-0 overflow-hidden">
      <div className="p-5">
        <h2 className="section-title">Research records</h2>
        <Form
          options={{ preserveScroll: true }}
          route={route}
          className="relative mt-4"
          errorBag="search"
        >
          {({ processing, errors }) => (
            <>
              <input
                aria-label="Search records"
                name="q"
                defaultValue={data.query}
                placeholder="Search evidence…"
                maxLength={180}
                className="input pr-12"
              />
              <button
                type="submit"
                className="absolute inset-y-0 right-0 px-3 text-teal-300"
                aria-label="Search"
                disabled={processing}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                >
                  <circle cx="8" cy="8" r="6" />
                  <path d="m13 13 5 5" />
                </svg>
              </button>
              {Object.values(errors).map((message) => (
                <p role="alert" key={String(message)}>
                  {String(message)}
                </p>
              ))}
            </>
          )}
        </Form>
        {data.query && (
          <Link route={route} qs={{ view }} className="mt-3 block text-sm text-teal-300">
            Clear search ×
          </Link>
        )}
      </div>
      {!data.items.length && (
        <p className="p-5 pt-0 text-sm leading-6 text-slate-400">
          {data.query
            ? 'No matching evidence.'
            : 'No published results yet. Start an experiment from the seed.'}
        </p>
      )}
      {data.items.map((item) => (
        <Link
          key={item.oid.raw}
          route={route}
          qs={{ oid: item.oid.raw, q: data.query || undefined, offset: data.offset }}
          className={'record ' + (item.oid.raw === data.selection?.oid.raw ? 'selected' : '')}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-xs text-slate-400">{item.oid.formatted}</span>
            <span
              className={
                item.outcome === 'passed' && !item.disputed && !item.needsReview
                  ? 'success'
                  : 'muted'
              }
            >
              {item.disputed
                ? 'disputed'
                : item.needsReview
                  ? 'under review'
                  : (item.outcome ?? item.kind)}
            </span>
          </div>
          {item.reason && <p className="mt-2 text-xs font-medium text-teal-300">{item.reason}</p>}
          <p className="my-2 text-sm leading-6">{item.summary}</p>
          {item.hypothesis && (
            <span className="mt-1 block break-words text-xs font-medium text-teal-200">
              Hypothesis · {item.hypothesis}
            </span>
          )}
          <p className="text-xs text-slate-400">
            {item.owner ?? 'OpenSwarm'} · {item.kind} · {item.scope}
          </p>
        </Link>
      ))}
      <div className="flex justify-between gap-2 p-4 text-sm text-teal-300">
        {data.offset > 0 && (
          <Link route={route} qs={{ view, q: data.query || undefined }}>
            First page
          </Link>
        )}
        {data.next !== null && (
          <Link route={route} qs={{ q: data.query || undefined, offset: data.next }}>
            More records →
          </Link>
        )}
      </div>
    </aside>
  )
}
