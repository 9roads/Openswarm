import { Link } from '@adonisjs/inertia/react'
import DiscoveriesMenu from './discoveries_menu'
import type { BeyondPage } from './types'

function section(page: BeyondPage['page']) {
  switch (page.view) {
    case 'finds':
    case 'discoveries':
      return 'finds'
    case 'evidence':
      return page.entry.details ? 'finds' : 'research'
    case 'unavailable':
      return 'research'
    default:
      return page.view
  }
}

export default function Navigation({ page }: { page: BeyondPage['page'] }) {
  const current = section(page)
  return (
    <nav className="bn-nav" aria-label="Mission">
      <Link route="beyond-neptune" aria-current={current === 'progress' ? 'page' : undefined}>
        Overview
      </Link>
      <DiscoveriesMenu
        current={current === 'finds'}
        active={
          page.view === 'finds' ? null : page.view === 'discoveries' ? page.objective : undefined
        }
      />
      <Link route="beyond.research" aria-current={current === 'research' ? 'page' : undefined}>
        Board
      </Link>
      <Link route="beyond.history" aria-current={current === 'history' ? 'page' : undefined}>
        Stories
      </Link>
    </nav>
  )
}
