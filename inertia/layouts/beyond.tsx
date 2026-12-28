import type { BeyondPage } from '~/components/beyond_neptune/types'
import { names } from '~/components/beyond_neptune/goals'
import JoinSwarm from '~/components/beyond_neptune/join_swarm'
import { Planet, Rings } from '~/components/beyond_neptune/logo'
import Navigation from '~/components/beyond_neptune/navigation'
import icon from '~/components/beyond_neptune/favicon.svg'
import useProgress from '~/components/beyond_neptune/use_progress'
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

function SyncStatus({ page, beyondDemo }: { page: BeyondPage['page']; beyondDemo?: boolean }) {
  const live = useProgress(page.sync, beyondDemo)
  return (
    <span role="status" className="bn-live" data-connected={live.startsWith('Live')}>
      {live}
    </span>
  )
}

export default function BeyondLayout({ children, data }: InertiaProps<{ data?: BeyondPage }>) {
  const { beyondDemo } = usePage().props
  const page = data?.page
  const attribution = (
    <>
      Powered by{' '}
      <b>
        <Rings /> OpenSwarm
      </b>
    </>
  )
  return (
    <div className="bn">
      <Head
        title={
          page && page.view !== 'progress' ? title(page) + ' · Beyond Neptune' : 'Beyond Neptune'
        }
      >
        <link rel="icon" type="image/svg+xml" href={icon} />
      </Head>
      {beyondDemo && <aside className="bn-demo">Demo · 10,000 fictional reports</aside>}
      <header>
        <Link route="home" className="bn-home">
          <Planet />
          Beyond Neptune
        </Link>
        {page && <Navigation page={page} />}
        {page && page.view !== 'progress' && <JoinSwarm />}
      </header>
      <main data-view={page?.view ?? 'offline'}>{children}</main>
      <footer>
        {beyondDemo ? (
          <span className="bn-powered">{attribution}</span>
        ) : (
          <Link route="directory" className="bn-powered">
            {attribution}
          </Link>
        )}
        {page && <SyncStatus page={page} beyondDemo={beyondDemo} />}
      </footer>
    </div>
  )
}
