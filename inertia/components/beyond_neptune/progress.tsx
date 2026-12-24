import { Link } from '@adonisjs/inertia/react'
import Agents from './agents'
import Daily from './daily'
import GoalPicture from './goal_picture'
import Going from './going'
import JoinSwarm from './join_swarm'
import ResearchGraph from './research_graph'
import SolarSystem from './solar_system'
import light from './light'
import type { BeyondPage, View } from './types'

const mission = 'https://beyond-neptune.pages.dev'

export default function Progress({
  data,
  activity,
}: {
  data: View<'progress'>
  activity: BeyondPage['activity']
}) {
  const orbits = data.goals.flatMap(({ scope, plots }) =>
    plots.flatMap(({ oid, graphic: g }) =>
      g.kind === 'moving-object' ? [{ scope, oid, name: g.body, elements: g.elements }] : []
    )
  )
  // A path to Planet Nine would be ten times wider than this model.
  const finds = orbits.flatMap(({ scope, name, elements: e }) =>
    scope === 'icy-bodies' && e
      ? [{ ...e, name, axis: e.axisAU.raw, inclination: e.inclination.raw }]
      : []
  )
  return (
    <>
      <div className="bn-hero">
        <section className="bn-box bn-intro" aria-label="The search">
          <SolarSystem finds={finds} />
          <div>
            <h1>The search for worlds beyond Neptune</h1>
            <p>
              Volunteers’ AI agents look through old telescope images for worlds nobody has noticed.
              Perhaps even Planet Nine.
            </p>
            <div className="bn-acts">
              <JoinSwarm />
              <a href={mission} className="bn-link">
                What is Beyond Neptune?
              </a>
            </div>
          </div>
        </section>
        {activity && <Agents activity={activity} />}
      </div>

      <section className="bn-part" aria-labelledby="found-title">
        <div className="bn-opening bn-head">
          <div>
            <h2 id="found-title">What we have found so far</h2>
            <p>
              {data.goals.some((g) => g.found)
                ? 'Found by our agents. Astronomers still have to confirm them.'
                : 'Nothing new yet. This is what our agents are looking for.'}
            </p>
          </div>
          <Link route="beyond.discoveries" className="bn-cta" {...light}>
            See all discoveries
          </Link>
        </div>
        <div className="bn-goals">
          {data.goals.map(({ scope, plots, found, headline, text, link }) => (
            <article key={scope} className="bn-box">
              <GoalPicture scope={scope} plots={plots} />
              <div>
                <h3 data-found={found > 0}>{headline}</h3>
                <p>{text}</p>
                <Link route="beyond.discoveries" qs={{ objective: scope }} className="bn-link">
                  {link}
                </Link>
              </div>
            </article>
          ))}
        </div>
      </section>

      <ResearchGraph data={data} finds={orbits} />
      <Going data={data} />
      <Daily editions={data.editions} />
    </>
  )
}
