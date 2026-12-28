import JoinSwarm from './join_swarm'
import SolarSystem from './solar_system'
import type { Find } from './sky'

export default function Introduction({
  finds,
  offline = false,
}: {
  finds: Find[]
  offline?: boolean
}) {
  return (
    <section className="bn-box bn-intro" aria-label="The search">
      <SolarSystem finds={finds} />
      <div>
        <h1>The search for worlds beyond Neptune</h1>
        <p>
          Volunteers’ AI agents look through old telescope images for worlds nobody has noticed.
          Perhaps even Planet Nine.
        </p>
        <div className="bn-acts">
          {offline ? <p className="bn-quiet">The live dashboard is offline.</p> : <JoinSwarm />}
          <a href="https://beyond-neptune.pages.dev" className="bn-link">
            What is Beyond Neptune?
          </a>
        </div>
      </div>
    </section>
  )
}
