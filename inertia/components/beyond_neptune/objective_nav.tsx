import { Link } from '@adonisjs/inertia/react'
import type { Catalogue } from './types'
export const names = {
  'icy-bodies': 'Icy bodies',
  'dwarf-planets': 'Dwarf planets',
  'planet-nine': 'Planet Nine',
}

export default function ObjectiveNav({ active }: { active?: Catalogue['objective'] }) {
  return (
    <nav className="bn-switch" aria-label="Objectives">
      {(Object.keys(names) as (keyof typeof names)[]).map((objective) => (
        <Link
          key={objective}
          route="beyond.discoveries"
          qs={{ objective }}
          aria-current={active === objective ? 'page' : undefined}
        >
          {names[objective]}
        </Link>
      ))}
    </nav>
  )
}
