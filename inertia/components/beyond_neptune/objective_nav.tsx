import { Link } from '@adonisjs/inertia/react'
import { ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Catalogue } from './types'

export const names = {
  'icy-bodies': 'Icy bodies',
  'dwarf-planets': 'Dwarf planets',
  'planet-nine': 'Planet Nine',
}

export default function ObjectiveNav({
  current,
  active,
}: {
  current: boolean
  active?: Catalogue['objective']
}) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function dismiss(event: Event) {
      if (!(event.target instanceof Node) || menu.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [open])

  return (
    <div
      className="bn-discoveries"
      ref={menu}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        setOpen(false)
        trigger.current?.focus()
      }}
    >
      <button
        type="button"
        ref={trigger}
        aria-current={current ? 'true' : undefined}
        aria-expanded={open}
        aria-controls="bn-objectives"
        onClick={() => setOpen(!open)}
      >
        Discoveries <ChevronDown size={14} aria-hidden="true" />
      </button>
      <ul id="bn-objectives" hidden={!open}>
        {(Object.keys(names) as (keyof typeof names)[]).map((objective) => (
          <li key={objective}>
            <Link
              route="beyond.discoveries"
              qs={{ objective }}
              aria-current={active === objective ? 'page' : undefined}
              onClick={() => setOpen(false)}
            >
              {names[objective]}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}
