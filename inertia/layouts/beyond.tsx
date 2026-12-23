import { createContext } from 'react'
import type { BeyondPage } from '~/components/beyond_neptune/types'
import Navigation from '~/components/beyond_neptune/navigation'
import useProgress from '~/hooks/use_progress'
import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { InertiaProps } from '~/types'
import JoinMission from '~/components/join_mission'
import '@fontsource-variable/geist'
import '~/css/beyond.css'
import '~/css/beyond_discoveries.css'

export const LiveStatus = createContext('Connecting')

function title(page: BeyondPage['page']) {
  switch (page.view) {
    case 'progress':
      return 'Beyond Neptune'
    case 'discoveries':
      return page.objectives.find((o) => o.scope === page.objective)?.label ?? 'Discoveries'
    case 'research':
      return 'Research board'
    case 'history':
      return 'Mission updates'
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
      <Head title={home ? title(page) : title(page) + ' · Beyond Neptune'} />
      {beyondDemo && <aside className="bn-demo">Demo · 10,000 fictional reports</aside>}
      <header className="bn-edge">
        <Link route="beyond-neptune" className="bn-home">
          <svg width="35" height="32" viewBox="0 0 36 32" aria-hidden="true">
            <g transform="translate(18 16) rotate(-32)">
              <ellipse rx="19" ry="7.5" stroke="currentColor" fill="none" strokeWidth="1.25" />
              <circle r="8" fill="var(--blue)" />
              <path d="M-9 6.6 Q0 8.6 9 6.6" stroke="white" fill="none" strokeWidth="1.3" />
              <circle cx="13" cy="-5.5" r="2.5" fill="currentColor" />
            </g>
          </svg>
          Beyond Neptune
        </Link>
        <Navigation page={page} />
        {!beyondDemo && <JoinMission mission="beyond-neptune" />}
      </header>
      <main className="bn-edge">
        <LiveStatus.Provider value={live}>
          {home ? children : <div className="bn-inner">{children}</div>}
        </LiveStatus.Provider>
      </main>
      <footer className="bn-edge">
        <Link route="home" className="bn-home">
          OpenSwarm
        </Link>
        {!data.activity && (
          <span className="bn-meta" role="status">
            {live}
          </span>
        )}
        {!beyondDemo && researchEnabled && <Link route="neptune">Neptune Benchmark</Link>}
      </footer>
    </div>
  )
}
