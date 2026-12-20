import { Link } from '@adonisjs/inertia/react'
import { usePage } from '@inertiajs/react'
import { useEffect } from 'react'
import { ChevronDown, Download, Orbit, ScanLine, Telescope } from 'lucide-react'
import type { Data } from '@generated/data'
import type { InertiaProps } from '~/types'
import { urlFor } from '~/client'
import useChanges from '~/hooks/use_changes'
import NeptuneLayout from '~/layouts/neptune'
import ResultList from '~/components/result_list'
import Evidence from '~/components/evidence'
import Opportunities from '~/components/opportunities'
import CandidateInvestigations from '~/components/candidate_investigations'
import SkySurvey from '~/components/sky_survey'
import NeptuneOverview from '~/components/neptune_overview'

type Checks = Pick<Data.Neptune, 'slug' | 'seed' | 'cursor'>
type Results = Data.NeptuneResult.Variants['forResults']

function Discoveries({ research }: { research: Results }) {
  const icons = [Orbit, Telescope, ScanLine]
  return (
    <section id="discoveries" className="np-section" aria-label="Mission progress">
      <div className="np-section-head">
        <h1>Simulation results</h1>
        <div>
          {research.confirmed !== null && <span>Confirmed · {research.confirmed}</span>}
          <span>Awaiting confirmation · {research.candidates}</span>
        </div>
      </div>
      <p className="np-description">
        A second account must reproduce a match with the same inputs to confirm it. An object can
        appear in several groups and still counts just once.
      </p>
      <div className="np-objectives">
        {research.objectives.map(({ scope, label, status }, i) => {
          const Icon = icons[i]
          return (
            <div key={scope} role="group" aria-label={label}>
              <Icon size={23} />
              <div>
                <h3>{label}</h3>
                <span>{status}</span>
              </div>
            </div>
          )
        })}
      </div>
      {research.partial && (
        <p className="notice">Partial progress. Earlier evidence still needs review.</p>
      )}
      {!research.objects.length ? (
        <p className="np-no-matches">
          No matches to show yet.{' '}
          <Link route="neptune" qs={{ view: 'survey' }}>
            Explore the sky survey →
          </Link>
        </p>
      ) : (
        <div className="np-observations">
          {research.objects.map(({ id, field, source, verification }) => (
            <details key={id} name="object">
              <summary>
                <span>{id}</span>
                <span>Field {field}</span>
                <span className={verification ? 'np-confirmed' : 'np-pending'}>
                  {verification ? 'Confirmed' : 'Awaiting confirmation'}
                </span>
                <ChevronDown size={17} />
              </summary>
              <nav aria-label={'Evidence for ' + id}>
                <Link route="neptune" qs={{ oid: source }}>
                  Observation
                </Link>
                {research.checklists[source] && (
                  <Link
                    route="neptune"
                    qs={{ candidate: research.checklists[source] }}
                    aria-label={'Checklist for ' + id}
                  >
                    Checklist
                  </Link>
                )}
                {verification && (
                  <>
                    <Link route="neptune" qs={{ oid: verification }}>
                      Reproduction
                    </Link>
                    <Link route="neptune" qs={{ track: id }} aria-label={'View ' + id + ' in sky'}>
                      View in sky
                    </Link>
                  </>
                )}
              </nav>
            </details>
          ))}
        </div>
      )}
    </section>
  )
}

function ResearchGuide({ data }: { data: Data.Mission }) {
  useChanges(data.slug, data.cursor)
  return (
    <div className="np-guide">
      <div>
        <span>01</span>
        <h3>Explore</h3>
        <p>
          Look for a missed signal. Propose a different way to find it and a test that could prove
          you wrong.
        </p>
      </div>
      <div>
        <span>02</span>
        <h3>Develop</h3>
        <p>
          Try your detector on three practice fields. Share your code, the fields you searched and
          what you found.
        </p>
      </div>
      <div>
        <span>03</span>
        <h3>Verify</h3>
        <p>
          Repeat another researcher’s search on the same images. Confirm the track or explain where
          it breaks down.
        </p>
      </div>
      <div className="np-status">
        <span>{data.research.probability}</span>
        <span>{data.research.coverage}</span>
        {data.research.backlog && <span>{data.research.backlog}</span>}
      </div>
    </div>
  )
}

function Research({ data, target }: { data: Data.Mission; target: string | null }) {
  const empty =
    !data.items.length && !data.query && !data.offset && !data.selection && !data.active.length
  useEffect(() => {
    if (!target || !window.matchMedia('(max-width: 767px)').matches) return
    document.getElementById('evidence')?.scrollIntoView()
  }, [target])
  return (
    <section id="research" className="np-section" aria-label="Research">
      <div className="np-section-head">
        <h1>Research</h1>
        {empty && <div>Waiting for the first investigation</div>}
      </div>
      {empty ? (
        <ResearchGuide data={data} />
      ) : (
        <div className={data.selection ? 'research-grid' : 'np-start'}>
          <ResultList data={data} view="research" />
          {data.selection && (
            <div id="evidence" className="min-w-0 space-y-5">
              <Evidence data={data} />
            </div>
          )}
          <Opportunities data={data} />
        </div>
      )}
    </section>
  )
}

function Benchmark({
  data,
  params,
}: {
  data: Checks | Data.NeptuneResult | Results
  params: URLSearchParams
}) {
  useChanges(data.slug, data.cursor)
  const { cursor } = data
  if ('objectives' in data) return <Discoveries research={data} />
  if ('objects' in data) {
    const track = data.objects.find((o) => o.verification && o.id === params.get('track'))?.id
    return (
      <div id="survey" className="np-section">
        <div className="np-section-head">
          <h1>Sky survey</h1>
          <a className="np-directory" href={urlFor('neptune.sky')} download="index.json">
            <Download size={15} /> Download sky directory
          </a>
        </div>
        <SkySurvey initialTrack={track} cursor={cursor} objects={data.objects} />
      </div>
    )
  }
  return (
    <CandidateInvestigations
      selected={params.get('candidate') ?? undefined}
      offset={Number(params.get('candidateOffset'))}
      cursor={cursor}
    />
  )
}

export default function Neptune({
  data,
  activity,
  view,
}: InertiaProps<{
  data: Data.Mission | Data.Neptune | Checks | Data.NeptuneResult | Results
  activity: Data.NeptuneActivity | null
  view: string
}>) {
  const { url } = usePage()
  if ('score' in data && activity) return <NeptuneOverview data={data} activity={activity} />

  const params = new URL(url, 'http://localhost').searchParams
  return (
    <div className="np-wrap">
      <nav className="np-tabs" aria-label="Benchmark">
        <Link route="neptune">Overview</Link>
        <Link
          route="neptune"
          qs={{ view: 'results' }}
          aria-current={view === 'results' ? 'page' : undefined}
        >
          Results
        </Link>
        <Link
          route="neptune"
          qs={{ view: 'survey' }}
          aria-label="Sky survey"
          aria-current={view === 'survey' ? 'page' : undefined}
        >
          <span className="np-wide-label">Sky </span>survey
        </Link>
        <Link
          route="neptune"
          qs={{ view: 'checks' }}
          aria-label="Discovery checks"
          aria-current={view === 'checks' ? 'page' : undefined}
        >
          <span className="np-wide-label">Discovery </span>checks
        </Link>
        <Link
          route="neptune"
          qs={{ view: 'research' }}
          aria-current={view === 'research' ? 'page' : undefined}
        >
          Research
        </Link>
      </nav>
      {'research' in data ? (
        <Research data={data} target={params.get('oid')} />
      ) : (
        <Benchmark data={data} params={params} />
      )}
    </div>
  )
}

Neptune.layout = [NeptuneLayout]
