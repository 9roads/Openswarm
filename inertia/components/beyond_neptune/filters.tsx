import { Form, Link } from '@adonisjs/inertia/react'
import type { List } from './types'

export default function Filters({ data }: { data: List }) {
  const discoveries = data.view === 'discoveries'
  const route = discoveries ? 'beyond.discoveries' : 'beyond.research'
  return (
    <Form
      className="bn-filters"
      route={route}
      errorBag="beyondFilters"
      options={{ preserveScroll: discoveries }}
    >
      {({ processing, errors }) => (
        <>
          {discoveries && (
            <label>
              Included in progress
              <select name="objective" defaultValue={data.objective}>
                <option value="">All claims</option>
                {data.objectives.map((o) => (
                  <option key={o.scope} value={o.scope}>
                    {o.label}
                  </option>
                ))}
              </select>
              {'objective' in errors && <span role="alert">{String(errors.objective)}</span>}
            </label>
          )}
          <label>
            {discoveries ? 'Original objective' : 'Objective'}
            <select name="scope" defaultValue={data.scope}>
              <option value="">All objectives</option>
              {data.objectives.map((o) => (
                <option key={o.scope} value={o.scope}>
                  {o.label}
                </option>
              ))}
            </select>
            {'scope' in errors && <span role="alert">{String(errors.scope)}</span>}
          </label>
          {discoveries && (
            <label>
              Discovery type
              <select name="type" defaultValue={data.type}>
                <option value="">All types</option>
                {data.categories.map((c) => (
                  <option key={c.type} value={c.type}>
                    {c.label}
                  </option>
                ))}
              </select>
              {'type' in errors && <span role="alert">{String(errors.type)}</span>}
            </label>
          )}
          {!discoveries && (
            <label>
              Report type
              <select name="kind" defaultValue={data.kind}>
                <option value="">All reports</option>
                {data.kinds.map(({ kind, label }) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
              </select>
              {'kind' in errors && <span role="alert">{String(errors.kind)}</span>}
            </label>
          )}
          <label>
            Keywords
            <input
              type="search"
              defaultValue={data.q}
              name="q"
              maxLength={180}
              placeholder="Search reports"
            />
            {'q' in errors && <span role="alert">{String(errors.q)}</span>}
          </label>
          <button disabled={processing} type="submit" className="np-enter">
            Search
          </button>
          <Link
            route={route}
            qs={discoveries ? (data.objective ? { objective: data.objective } : { offset: 0 }) : {}}
          >
            Clear
          </Link>
        </>
      )}
    </Form>
  )
}
