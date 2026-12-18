import { Link } from '@adonisjs/inertia/react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import ResultList from '~/components/result_list'
import Evidence from '~/components/evidence'
import Opportunities from '~/components/opportunities'

export default function Neptune({ data }: InertiaProps<{ data: Data.Mission }>) {
  const research = data.research!
  return (
    <>
      <p className="eyebrow">Open research / Synthetic sky</p>
      <h1 className="page-title">Beyond Neptune</h1>
      <p className="mb-6 max-w-3xl text-sm leading-6 text-slate-400">
        {research.resources} {research.evidence}
      </p>
      <section aria-label="Mission progress" className="panel mb-6 p-5">
        <div className="flex flex-wrap gap-x-10 gap-y-4">
          <div>
            <h2 className="section-title">Distinct objects</h2>
            <p className="mt-1 text-sm text-teal-300">
              Confirmed · {research.confirmed}{' '}
              <span className="text-slate-400"> / Candidates · {research.candidates}</span>
            </p>
          </div>
          {research.objectives.map(({ scope, label, status }) => (
            <div key={scope} role="group" aria-label={label}>
              <p className="text-sm font-medium">{label}</p>
              <p className="mt-1 text-sm text-slate-400">{status}</p>
            </div>
          ))}
        </div>
        {research.partial && (
          <p className="notice">Partial progress. Earlier evidence still needs review.</p>
        )}
        {research.objects.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-5 border-t border-slate-800 pt-4 text-sm">
            {research.objects.map(({ id, source, verification }) => (
              <div key={id} className="flex gap-3">
                <Link route="neptune" qs={{ oid: source }} className="text-teal-300">
                  {id} · Observation ↗
                </Link>
                {verification ? (
                  <Link route="neptune" qs={{ oid: verification }} className="text-teal-300">
                    Reproduction ↗
                  </Link>
                ) : (
                  <span className="text-slate-400">Candidate</span>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      <div className="research-grid">
        <ResultList data={data} />
        <div className="min-w-0 space-y-5">
          <Evidence data={data} />
        </div>
        <Opportunities data={data} />
      </div>
    </>
  )
}
