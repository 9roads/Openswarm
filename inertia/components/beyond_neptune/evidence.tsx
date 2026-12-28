import { Link } from '@adonisjs/inertia/react'
import { ArrowRight } from 'lucide-react'
import Checks from './checks'
import Comparison from './comparison'
import Record from './record'
import Sightings from './sightings'
import World from './world'
import type { Claimed, Entry, EvidencePage, World as Subject } from './types'

function claimed(entry: Entry | null): entry is Claimed {
  return !!entry?.details
}

function subject(data: EvidencePage): data is EvidencePage & { world: Subject } {
  return data.world !== null
}

export default function Evidence({ data }: { data: EvidencePage }) {
  return subject(data) ? <Story data={data} /> : <Report data={data} />
}

function Story({ data }: { data: EvidencePage & { world: Subject } }) {
  // The orbit always comes first, whichever claim opened the page.
  const claims = [data.entry, data.companion]
    .filter(claimed)
    .sort((a, b) => a.details.graphic.kind.localeCompare(b.details.graphic.kind))
  return (
    <>
      <World data={data} />
      <Sightings data={data} />
      <Checks claims={claims} name={data.world.name} />
      <details className="bn-record" open={!!data.backlinks || !!data.offset || undefined}>
        <summary>
          <span>Full record</span>
          <span className="bn-note">Every test, number, source and file</span>
        </summary>
        {claims.map((entry) => (
          <section key={entry.oid} aria-labelledby={'record-' + entry.oid}>
            <h3 id={'record-' + entry.oid}>{entry.details.subject}</h3>
            <p className="bn-meta">
              {entry.date} · {entry.handle} · {entry.scope} · Version {entry.details.version} ·{' '}
              {entry.details.conclusion} · {entry.details.status}
            </p>
            <Record
              data={{
                ...data,
                entry,
                ...(entry.oid !== data.entry.oid && { offset: 0, backlinks: 0 }),
              }}
            />
          </section>
        ))}
      </details>
    </>
  )
}

function Report({ data }: { data: EvidencePage }) {
  const e = data.entry
  return (
    <>
      <p className="bn-meta">
        {e.date} · {e.handle} · {e.finding?.label ?? e.typeLabel} · {e.scope}
      </p>
      <h1 className="bn-title">{e.subject ?? e.summary}</h1>
      {e.subject && <p className="bn-lead">{e.summary}</p>}
      {e.disputed && (
        <p className="bn-disputed">Disputed · A public report challenges this result.</p>
      )}
      {e.claim && (
        <Link className="bn-next" route="beyond.evidence" routeParams={{ oid: e.claim }}>
          Open the claim <ArrowRight size={16} />
        </Link>
      )}
      {e.finding && <Comparison report={e.finding} />}
      {e.repeat && <Comparison report={e.repeat} />}
      <Record data={data} />
    </>
  )
}
