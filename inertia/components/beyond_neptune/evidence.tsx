import { Link } from '@adonisjs/inertia/react'
import { usePage } from '@inertiajs/react'
import { ArrowRight, ChevronDown } from 'lucide-react'
import Reports from './reports'
import Comparison from './comparison'
import Profile from './profile'
import Checks from './checks'
import Observation from './observation'
import ResearchPages from './research_pages'
import type { EvidencePage } from './types'

export default function Evidence({ data }: { data: EvidencePage }) {
  const e = data.entry
  const d = e.details
  return (
    <>
      {d ? (
        <Profile entry={e} />
      ) : (
        <>
          <p className="bn-meta">
            {e.date} · {e.handle} · {e.finding?.label ?? e.kind} · {e.scope}
          </p>
          <h1 className="bn-title">{e.subject ?? e.summary}</h1>
          {e.subject && <p className="bn-intro">{e.summary}</p>}
          {e.disputed && (
            <p className="bn-correction">Disputed · A public report challenges this result.</p>
          )}
          {e.claim && (
            <Link className="bn-next" route="beyond.evidence" routeParams={{ oid: e.claim }}>
              Open the claim <ArrowRight size={16} />
            </Link>
          )}
        </>
      )}
      {e.finding && <Comparison report={e.finding} />}
      {e.repeat && <Comparison report={e.repeat} />}
      <Checks entry={e} />
      {d ? (
        <details className="bn-technical" open={!!data.backlinks || !!data.offset || undefined}>
          <summary>
            Evidence <ChevronDown size={20} />
          </summary>
          <h3>{d.subject}</h3>
          <p className="bn-meta">
            {e.date} · {e.handle} · {e.scope} · Version {d.version} · {d.conclusion}
          </p>
          {d.status === 'Supported' && <p>{d.reason}</p>}
          <Research data={data} />
        </details>
      ) : (
        <Research data={data} />
      )}
    </>
  )
}

function Research({ data }: { data: EvidencePage }) {
  const { beyondDemo } = usePage<{ beyondDemo?: boolean }>().props
  const e = data.entry
  const d = e.details
  return (
    <>
      {d && (
        <section className="bn-split">
          <div>
            <h2>What was tested</h2>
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
      {!!e.timeline.length && (
        <section className="bn-split">
          <div>
            <h2>Exposure timeline</h2>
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
          <h2>Measurements</h2>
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
            <h2>Findings</h2>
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
          <h2>Data sources</h2>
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
          <h2>Sources and prior work</h2>
          <Reports rows={e.upstream} />
        </section>
      )}
      {e.related.length > 0 && (
        <section className="bn-split">
          <h2>Same object</h2>
          <Reports rows={e.related} />
        </section>
      )}
      {(e.downstream.length > 0 || !!data.backlinks) && (
        <section className="bn-split">
          <h2>Later research</h2>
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
      {!beyondDemo && <Reproduce entry={e} />}
    </>
  )
}

function Reproduce({ entry: e }: { entry: EvidencePage['entry'] }) {
  return (
    <section className="bn-split">
      <div>
        <h2>Reproduce this work</h2>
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
