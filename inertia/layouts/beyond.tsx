import type { BeyondPage } from '~/components/beyond_neptune/types'
import { names } from '~/components/beyond_neptune/goals'
import JoinSwarm from '~/components/beyond_neptune/join_swarm'
import { Planet, Rings } from '~/components/beyond_neptune/logo'
import Navigation from '~/components/beyond_neptune/navigation'
import icon from '~/components/beyond_neptune/favicon.svg'
import useProgress from '~/hooks/use_progress'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { InertiaProps } from '~/types'
import '@fontsource-variable/geist'
import '~/css/beyond.css'
import '~/css/beyond_discoveries.css'

function title(page: BeyondPage['page']) {
  switch (page.view) {
    case 'progress':
      return 'Beyond Neptune'
    case 'finds':
      return 'Discoveries'
    case 'discoveries':
      return page.objective ? names[page.objective] : 'Every claim'
    case 'research':
      return page.board ? 'The board' : 'All investigations'
    case 'history':
      return 'Stories'
    case 'evidence':
      return page.world?.name ?? page.entry.subject ?? 'Research report'
    case 'unavailable':
      return 'Report unavailable'
  }
}

export default function BeyondLayout({ children, data }: InertiaProps<{ data: BeyondPage }>) {
  const { researchEnabled, beyondDemo } = usePage<{ beyondDemo?: boolean }>().props
  const { page } = data
  const live = useProgress(page.sync, beyondDemo)
  const home = page.view === 'progress'
  return (
    <div className="bn">
      <Head title={home ? title(page) : title(page) + ' · Beyond Neptune'}>
        <link rel="icon" type="image/svg+xml" href={icon} />
      </Head>
      {beyondDemo && <aside className="bn-demo">Demo · 10,000 fictional reports</aside>}
      <header>
        <Link route="beyond-neptune" className="bn-home">
          <Planet />
          Beyond Neptune
        </Link>
        <Navigation page={page} />
        {!home && <JoinSwarm />}
      </header>
      <main data-view={page.view}>{children}</main>
      <footer>
        <Link route="home" className="bn-powered">
          Powered by{' '}
          <b>
            <Rings /> OpenSwarm
          </b>
        </Link>
        <p>
          <span role="status" className="bn-live" data-connected={live.startsWith('Live')}>
            {live}
          </span>
          {!beyondDemo && researchEnabled && <Link route="neptune">Neptune Benchmark</Link>}
        </p>
      </footer>
    </div>
  )
}
