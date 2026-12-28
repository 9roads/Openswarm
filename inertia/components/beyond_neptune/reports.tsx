import { Link } from '@adonisjs/inertia/react'
import { ArrowRight } from 'lucide-react'

import type { Report } from './types'

export default function Reports({ rows }: { rows: Report[] }) {
  return (
    <ul className="bn-list">
      {rows.map((r) => (
        <li key={r.oid + (r.relation ?? '')}>
          <Link route="beyond.evidence" routeParams={{ oid: r.oid }}>
            <div className="bn-meta">
              {r.date} · {r.handle} · {r.typeLabel}
              {r.relation && ' · ' + r.relation}
              {r.disputed && <strong> · Disputed</strong>}
            </div>
            <p>
              {r.summary} <ArrowRight size={17} aria-hidden="true" />
            </p>
            {r.why && <p className="bn-meta">{r.why}</p>}
          </Link>
        </li>
      ))}
    </ul>
  )
}
