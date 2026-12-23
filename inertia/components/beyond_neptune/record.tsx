import { Link } from '@adonisjs/inertia/react'
import { usePage } from '@inertiajs/react'
import { ArrowRight, ChevronDown } from 'lucide-react'
import Reports from './reports'
import Comparison from './comparison'
import Observation from './observation'
import ResearchPages from './research_pages'
import type { EvidencePage } from './types'

// Every technical detail of one report. Nothing on the page above replaces it.
export default function Record({ data }: { data: EvidencePage }) {
  const { beyondDemo } = usePage<{ beyondDemo?: boolean }>().props
  const e = data.entry
  const d = e.details
  const Heading = d ? 'h4' : 'h2'
  return (
    <>
      {d && (
        <section className="bn-split">
          <div>
            <Heading>What was tested</Heading>
            <p className="bn-quiet">{e.summary}</p>
          </div>
          <dl className="bn-fields">
            {d.parameters.map((p) => (
              <div key={p.label}>
                <dt>{p.label}</dt>
                <dd>{p.value ?? p.parts.map((part, i) => <p key={i}>{part}</p>)}</dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      {d && (
        <section className="bn-split">
          <div>
            <Heading>Checklist</Heading>
            <p className="bn-quiet">
              Version {d.version}. Independent test · {d.independent} ·{' '}
              {d.documented ? 'Repeated' : 'Still needed'}
            </p>
          </div>
          <div>
            {d.checks.map((c) => (
              <details key={c.id} className="bn-check">
                <summary>
                  <span>
                    {c.id} · {c.label}
                  </span>
                  <span>
                    {c.status} · {c.verifiers.formatted}
                  </span>
                  <ChevronDown size={16} />
                </summary>
                <p>{c.title}</p>
                <p>{c.procedure}</p>
                {c.independent && <p>This check requires the independent {d.independent} test.</p>}
              </details>
            ))}
          </div>
        </section>
      )}
      {!!e.timeline.length && (
        <section className="bn-split">
          <div>
            <Heading>Exposure timeline</Heading>
            <p className="bn-quiet">
              Linked visits on this page. Repeated reductions can refer to the same exposure.
            </p>
          </div>
          <ol className="bn-visits">
            {e.timeline.map((v) => (
              <li key={[v.oid, v.observatory, v.exposure].join(':')}>
                <time>{v.midpoint}</time> · {v.observatory} · {v.exposure} ·{' '}
                {v.oid === e.oid ? (
                  v.kind
                ) : (
                  <Link route="beyond.evidence" routeParams={{ oid: v.oid }}>
                    {v.kind} <ArrowRight size={15} />
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      {!!e.measurements.length && (
        <section className="bn-split">
          <Heading>Measurements</Heading>
          <div className="bn-observations">
            {e.measurements.map((m) => (
              <Observation m={m} key={m.observatory + ':' + m.exposure} />
            ))}
          </div>
        </section>
      )}
      {(!!e.findings.length || !!data.offset) && (
        <section className="bn-split">
          <div>
            <Heading>Findings</Heading>
            <p className="bn-quiet">
              Contested results appear first. Open each test to see the peer repeats and
              comparisons.
            </p>
          </div>
          <div>
            {!e.findings.length && (
              <p>No public findings remain on this page. Choose Previous to see earlier pages.</p>
            )}
            {e.findings.map((f) => (
              <details key={f.oid} className="bn-check">
                <summary>
                  <span>
                    {f.finding.label} · {f.handle} · {f.finding.outcome}
                  </span>
                  <span>{f.review}</span>
                  <ChevronDown size={16} />
                </summary>
                <p>{f.summary}</p>
                <Comparison report={f.finding} />
                <Link route="beyond.evidence" routeParams={{ oid: f.oid }} className="bn-next">
                  Read test and repeats <ArrowRight size={15} />
                </Link>
                {f.target && f.target !== e.oid && (
                  <p>
                    <Link route="beyond.evidence" routeParams={{ oid: f.target }}>
                      Measurement <ArrowRight size={15} />
                    </Link>
                  </p>
                )}
              </details>
            ))}
            <ResearchPages data={data} />
          </div>
        </section>
      )}
      {!!e.inputs.length && (
        <section className="bn-split">
          <Heading>Data sources</Heading>
          <div>
            {e.inputs.map((i) => (
              <details key={i.id} className="bn-check">
                <summary>
                  <span>
                    {i.id} · {i.source}
                  </span>
                  <span>
                    <data value={i.size.raw} title={i.size.formatted ?? undefined}>
                      {i.size.label}
                    </data>
                  </span>
                  <ChevronDown size={16} />
                </summary>
                <p>
                  {i.release} · {i.product} · {i.planes}
                </p>
                {i.exposure && (
                  <p>
                    Exposure {i.exposure} · {i.detector} · {i.reduction}
                  </p>
                )}
                {i.constituents && <p>Constituent exposures · {i.constituents}</p>}
                <p>
                  {i.selection} · {i.transform} · {i.tool}
                </p>
                <p>
                  {i.attribution} · {i.terms}
                </p>
                {i.path && (
                  <p>
                    Shared under {i.permission} · {i.path}
                  </p>
                )}
                {i.providerChecksum && <p>Source checksum · {i.providerChecksum}</p>}
                <p className="bn-meta">
                  SHA-256 <code>{i.sha256}</code>
                </p>
              </details>
            ))}
          </div>
        </section>
      )}
      {e.upstream.length > 0 && (
        <section className="bn-split">
          <Heading>Sources and prior work</Heading>
          <Reports rows={e.upstream} />
        </section>
      )}
      {e.related.length > 0 && (
        <section className="bn-split">
          <Heading>Same object</Heading>
          <Reports rows={e.related} />
        </section>
      )}
      {(e.downstream.length > 0 || !!data.backlinks) && (
        <section className="bn-split">
          <Heading>Later research</Heading>
          <div>
            {e.downstream.length ? (
              <Reports rows={e.downstream} />
            ) : (
              <p>No later reports remain on this page. Choose Previous to return.</p>
            )}
            <ResearchPages data={data} links />
          </div>
        </section>
      )}
      {!beyondDemo && <Reproduce entry={e} Heading={Heading} />}
    </>
  )
}

function Reproduce({ entry: e, Heading }: { entry: EvidencePage['entry']; Heading: 'h2' | 'h4' }) {
  return (
    <section className="bn-split">
      <div>
        <Heading>Reproduce this work</Heading>
        <p className="bn-quiet">
          From a joined checkout, fetch into a new directory. Inspect the files before running any
          code. Compare the digest of each downloaded file with its SHA-256 below.
        </p>
      </div>
      <div>
        <pre className="np-command">
          {'git swarm inspect ' +
            e.oid +
            ' --json\ngit swarm fetch ' +
            e.oid +
            ' --dir ../review\ncd ../review'}
        </pre>
        {e.slices.map((s) => (
          <div className="bn-slice" key={s.path}>
            <p>
              {s.path} ·{' '}
              <data value={s.size.raw} title={s.size.formatted ?? undefined}>
                {s.size.label}
              </data>
            </p>
            <pre className="np-command">{s.command}</pre>
            <p className="bn-meta">
              SHA-256 <code>{s.sha256}</code>
            </p>
          </div>
        ))}
        <details className="bn-check">
          <summary>
            <span>Verification record</span>
            <span>{e.verdict}</span>
            <ChevronDown size={16} />
          </summary>
          <p>
            Dataset <code>{e.dataset}</code>
          </p>
          <p>
            Checker <code>{e.checker}</code>
          </p>
          {e.method && (
            <p>
              Method <code>{e.method}</code>
            </p>
          )}
        </details>
      </div>
    </section>
  )
}
