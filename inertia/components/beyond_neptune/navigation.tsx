import { Link } from '@adonisjs/inertia/react'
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
      <Link route="beyond.discoveries" aria-current={current === 'finds' ? 'page' : undefined}>
        Discoveries
      </Link>
      <Link route="beyond.research" aria-current={current === 'research' ? 'page' : undefined}>
        Board
      </Link>
      <Link route="beyond.history" aria-current={current === 'history' ? 'page' : undefined}>
        Stories
      </Link>
    </nav>
  )
}
