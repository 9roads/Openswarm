import { Link } from '@adonisjs/inertia/react'
import type { BeyondPage } from './types'

export default function Navigation({ page }: { page: BeyondPage['page'] }) {
  const section =
    page.view === 'evidence'
      ? page.entry.details
        ? 'discoveries'
        : 'research'
      : page.view === 'unavailable'
        ? 'research'
        : page.view
  return (
    <nav className="bn-nav" aria-label="Mission">
      <Link route="beyond-neptune" aria-current={section === 'progress' ? 'page' : undefined}>
        Overview
      </Link>
      <Link
        route="beyond.discoveries"
        aria-current={section === 'discoveries' ? 'page' : undefined}
      >
        Discoveries
      </Link>
      <Link route="beyond.research" aria-current={section === 'research' ? 'page' : undefined}>
        Research
      </Link>
      <Link route="beyond.history" aria-current={section === 'history' ? 'page' : undefined}>
        Updates
      </Link>
    </nav>
  )
}
