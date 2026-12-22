import type { Finding, Repeat } from './types'

export default function Comparison({ report: r }: { report: Finding | Repeat }) {
  return (
    <div className="bn-comparison">
      <h3>{'item' in r ? r.proposition : 'Peer repeat · ' + r.outcome}</h3>
      <p>
        {r.method} · {r.value.formatted} · denominator {r.denominator.formatted}
      </p>
      <p>Uncertainty · {r.uncertainty}</p>
      <p>
        Controls {r.controls} · {r.limitations}
      </p>
      {'item' in r ? (
        <>
          <p>
            Decision rule · {r.rule} · tolerance {r.tolerance.formatted}
          </p>
          <p>Result · {r.outcome}</p>
          {r.independent && (
            <>
              <p>
                Independent {r.independent.kind} · {r.independent.basis}
              </p>
              <p>
                Inputs · {r.independent.inputs} · Shared factors · {r.independent.shared}
              </p>
            </>
          )}
          <p>Next test · {r.nextTest}</p>
        </>
      ) : (
        <p>
          Access · {r.access} · {r.comparison}
        </p>
      )}
    </div>
  )
}
