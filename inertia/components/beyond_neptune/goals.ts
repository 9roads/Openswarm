import type { Catalogue } from './types'

type Scope = NonNullable<Catalogue['objective']>

export const names: Record<Scope, string> = {
  'icy-bodies': 'Icy worlds',
  'dwarf-planets': 'Dwarf planets',
  'planet-nine': 'Planet Nine',
}

// One logo colour per goal, the same wherever a goal needs a mark.
const hues: Record<Scope, string> = {
  'icy-bodies': 'var(--blue)',
  'dwarf-planets': 'var(--yellow)',
  'planet-nine': 'var(--red)',
}

export const scopes = Object.keys(names) as Scope[]

function known(scope: string | null): scope is Scope {
  return scope !== null && Object.hasOwn(names, scope)
}

export function goal(scope: string | null) {
  return known(scope) ? { name: names[scope], hue: hues[scope] } : null
}
