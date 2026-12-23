import { Link } from '@adonisjs/inertia/react'
import { ArrowRight } from 'lucide-react'
import NeptuneActivity from '~/components/neptune_activity'
import ResearchNumbers from './numbers'
import Overview from './overview'
import ResearchGraph from './research_graph'
import SolarSystem from './solar_system'
import JoinSwarm from './join_swarm'
import Diagram from './diagram'
import type { BeyondPage, View } from './types'

const goals = {
  'icy-bodies': 'Look for faint objects moving against the stars.',
  'dwarf-planets': 'Find worlds large enough for gravity to make them round.',
  'planet-nine': 'Test where a hidden planet could be orbiting.',
}

export default function Progress({
  data,
  live,
  activity,
  swarmOrigin,
}: {
  data: View<'progress'>
  live: string
  activity: BeyondPage['activity']
  swarmOrigin: string
}) {
  return (
    <>
      <section className="bn-hero">
        <div>
          <h1>
            The search
            <br />
            beyond Neptune
          </h1>
          <p>
            We’re searching telescope images for worlds beyond Neptune that astronomers may have
            missed.
          </p>
          <JoinSwarm origin={swarmOrigin} />
        </div>
        <SolarSystem />
      </section>
      <section aria-label="Three objectives" className="bn-goals">
        {data.objectives.map(({ scope, label, value, caption, evidence }) => (
          <article key={scope}>
            <Diagram scope={scope} />
            <div className="bn-goal">
              <h2>{label}</h2>
              <p>{goals[scope]}</p>
              <Link
                route="beyond.discoveries"
                qs={evidence}
                aria-label={'View evidence for ' + label}
                className="bn-metric"
              >
                <strong>{value}</strong>
                {caption && <span>{caption}</span>}
                <ArrowRight size={19} aria-hidden="true" />
              </Link>
            </div>
          </article>
        ))}
      </section>
      <Overview data={data} />
      <ResearchNumbers numbers={data.numbers} />
      {activity && <NeptuneActivity activity={activity} live={live} />}
      <ResearchGraph data={data} />
    </>
  )
}
