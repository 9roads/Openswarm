import { Link } from '@adonisjs/inertia/react'
import { ArrowRight, ChevronDown } from 'lucide-react'

import Status from './status'
import type { Entry } from './types'

export default function Checks({ entry: e }: { entry: Entry }) {
  const d = e.details
  if (!d) return null
  return (
    <>
      <section className="bn-split bn-progress-steps">
        <div>
          <h2>Discovery progress</h2>
          <p className="bn-quiet">
            {d.checks.filter((c) => c.status === 'Supported').length} of {d.checks.length} checks
            supported
          </p>
          <p className="bn-quiet">
            {e.date} · {e.handle}
          </p>
          <p className="bn-quiet">
            Independent test · {d.independent} · {d.documented ? 'Repeated' : 'Still needed'}
          </p>
        </div>
        <div>
          {d.checks.map((check) => (
            <details className="bn-check" key={check.id}>
              <summary>
                <span>{check.label}</span>
                <Status value={check.status} verifiers={check.verifiers} />
                <ChevronDown size={16} />
              </summary>
              <p>{check.procedure}</p>
              {check.independent && (
                <p>This check requires the independent {d.independent} test.</p>
              )}
              {e.findings
                .filter((f) => f.finding.item === check.id)
                .map((f) => (
                  <p key={f.oid}>
                    <Link route="beyond.evidence" routeParams={{ oid: f.oid }}>
                      {f.handle} · {f.finding.outcome} · {f.review} <ArrowRight size={15} />
                    </Link>
                  </p>
                ))}
            </details>
          ))}
          {e.more && <p className="bn-meta">Use the findings pages below for earlier evidence.</p>}
        </div>
      </section>
      {d.conclusion === 'planet nine candidate' && (
        <section className="bn-split bn-mass">
          <h2>Advanced milestone</h2>
          <div>
            <h3>Planetary mass</h3>
            <p>
              Does this object have the mass of a planet? A moon orbiting it or its pull on another
              body could tell us.
            </p>
            {d.massStudy ? (
              <Link route="beyond.evidence" routeParams={{ oid: d.massStudy.oid }}>
                Latest mass estimate · {d.massStudy.status} <ArrowRight size={16} />
              </Link>
            ) : (
              <span>Awaiting an independent measurement</span>
            )}
          </div>
        </section>
      )}
    </>
  )
}
