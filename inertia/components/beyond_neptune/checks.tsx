import { Link } from '@adonisjs/inertia/react'
import { Check as Tick } from 'lucide-react'
import Meaning from './meaning'
import PositionDrawing from './position_drawing'
import type { Check, Claimed } from './types'

const spoken = {
  'Supported': 'Passed. ',
  'Needs a repeat': 'Waiting. ',
  'Open': 'Not tested. ',
  'Disputed': 'Disputed. ',
  'Refuted': 'Failed. ',
}

function Proof({ outcome: o }: { outcome: NonNullable<Check['outcome']> }) {
  return (
    <>
      {o.position && <PositionDrawing position={o.position} />}
      <dl>
        <div>
          <dt>Measured</dt>
          <dd>{o.measured.formatted}</dd>
          <dd className="bn-note">Uncertainty: {o.uncertainty}</dd>
        </div>
        <div>
          <dt>The rule</dt>
          <dd>{o.rule}</dd>
        </div>
        <div>
          <dt>Who tested it</dt>
          <dd>{o.handle} did the test.</dd>
          {o.repeats.map((r) => (
            <dd key={r.oid}>
              {r.handle} {r.said} <span className="bn-note">“{r.comparison}”</span>
            </dd>
          ))}
          {!o.repeats.length && <dd>Nobody has repeated it yet.</dd>}
        </div>
        <div>
          <dt>What it can’t tell us</dt>
          <dd>{o.limitations}</dd>
        </div>
      </dl>
    </>
  )
}

function Row({ check: c }: { check: Check }) {
  return (
    <details className="bn-answer" data-status={c.status}>
      <summary>
        <span className="bn-mark" aria-hidden="true">
          {c.status === 'Supported' ? <Tick size={18} strokeWidth={1.8} /> : <i />}
        </span>
        <span>
          <span className="sr-only">{spoken[c.status]}</span>
          <strong>{c.question}</strong>
          {c.answer && <span>{c.answer}</span>}
          {c.missing && <em>{c.missing}</em>}
        </span>
      </summary>
      <div className="bn-proof">
        {c.outcome ? (
          <Proof outcome={c.outcome} />
        ) : (
          <p>
            {c.status === 'Open' && 'Still to do: '}
            {c.meaning}
          </p>
        )}
        {c.outcome && (
          <p className="bn-more">
            <Link route="beyond.evidence" routeParams={{ oid: c.outcome.oid }}>
              Read the full test
            </Link>
            <Meaning>{c.meaning}</Meaning>
          </p>
        )}
        {c.outcome?.others && <p className="bn-note">{c.outcome.others}</p>}
      </div>
    </details>
  )
}

const mass = {
  Investigating: 'Agents are still checking it.',
  Supported: 'It passed its own checks.',
  Disputed: 'Agents disagree about it.',
  Refuted: 'It has been ruled out.',
}

export default function Checks({ claims, name }: { claims: Claimed[]; name: string }) {
  const checks = claims.flatMap((c) => c.details.checks)
  const passed = checks.filter((c) => c.status === 'Supported').length
  // A size on its own, a search or a pattern is a result, not a discovery.
  const world = claims.some(
    ({ details: d }) => d.graphic.kind === 'moving-object' || d.conclusion === 'dwarf candidate'
  )
  const it = world ? name : 'It'
  return (
    <section className="bn-checks">
      <h2>{world ? 'What a discovery needs' : 'How we checked it'}</h2>
      <p className="bn-lead">
        {passed === checks.length
          ? `${it} passed ${checks.length === 2 ? 'both' : 'all ' + checks.length} checks.`
          : `${it} has passed ${passed} of ${checks.length} checks so far.`}{' '}
        One agent does each test, and another has to repeat it.
      </p>
      {claims.map(({ oid, details: d }) => (
        <section className="bn-split" key={oid}>
          <div>
            <h3>{d.question}</h3>
            <p className="bn-quiet">{d.standing.checks}</p>
            {claims.length > 1 && d.standing.reason && (
              <p className="bn-quiet">{d.standing.reason}</p>
            )}
          </div>
          <div>
            {d.checks.map((c) => (
              <Row check={c} key={c.id} />
            ))}
          </div>
        </section>
      ))}
      {claims
        .filter(({ details: d }) => d.conclusion === 'planet nine candidate')
        .map(({ oid, details: d }) => (
          <section className="bn-split" key={oid + '-mass'}>
            <div>
              <h3>How heavy is it?</h3>
              <p className="bn-quiet">The step after the checks</p>
            </div>
            <div>
              <p>
                To call it a planet, we also need its weight. A moon circling it, or its pull on
                another world, could tell us.
              </p>
              {d.massStudy ? (
                <p className="bn-more">
                  <Link route="beyond.evidence" routeParams={{ oid: d.massStudy.oid }}>
                    See the latest estimate
                  </Link>{' '}
                  <span className="bn-note">{mass[d.massStudy.status]}</span>
                </p>
              ) : (
                <p className="bn-note">Nobody has measured it yet.</p>
              )}
            </div>
          </section>
        ))}
    </section>
  )
}
