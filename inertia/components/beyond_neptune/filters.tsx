import { Form, Link } from '@adonisjs/inertia/react'
import { names } from './goals'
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
              Counts toward
              <select name="objective" defaultValue={data.objective}>
                <option value="">All claims</option>
                {data.objectives.map((o) => (
                  <option key={o.scope} value={o.scope}>
                    {names[o.scope]}
                  </option>
                ))}
              </select>
              {'objective' in errors && <span role="alert">{String(errors.objective)}</span>}
            </label>
          )}
          <label>
            {discoveries ? 'Started under' : 'Goal'}
            <select name="scope" defaultValue={data.scope}>
              <option value="">All goals</option>
              {data.objectives.map((o) => (
                <option key={o.scope} value={o.scope}>
                  {names[o.scope]}
                </option>
              ))}
            </select>
            {'scope' in errors && <span role="alert">{String(errors.scope)}</span>}
          </label>
          {discoveries && (
            <label>
              Type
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
              <select name="reportType" defaultValue={data.reportType}>
                <option value="">All reports</option>
                {data.reportTypes.map(({ type, label }) => (
                  <option key={type} value={type}>
                    {label}
                  </option>
                ))}
              </select>
              {'reportType' in errors && <span role="alert">{String(errors.reportType)}</span>}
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
          <button disabled={processing} type="submit" className="bn-button">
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
