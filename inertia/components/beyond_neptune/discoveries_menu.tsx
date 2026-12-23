import { Link } from '@adonisjs/inertia/react'
import { ChevronDown } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { names, scopes } from './goals'
import type { Catalogue } from './types'

type Goal = Catalogue['objective']

export default function DiscoveriesMenu({
  current,
  active,
}: {
  current: boolean
  // The goal on the page, null for the page with all of them.
  active?: Goal | null
}) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const hovered = useRef(false)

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

  // A mouse opens the menu by pointing at it. Touch and keyboard press the button.
  function hover(pointer: string, over: boolean) {
    if (pointer !== 'mouse') return
    hovered.current = over
    setOpen(over)
  }

  return (
    <div
      className="bn-menu"
      ref={menu}
      onPointerEnter={(event) => hover(event.pointerType, true)}
      onPointerLeave={(event) => hover(event.pointerType, false)}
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
        aria-controls="bn-goals-menu"
        onClick={() => setOpen(hovered.current || !open)}
      >
        Discoveries <ChevronDown size={14} aria-hidden="true" />
      </button>
      <ul id="bn-goals-menu" hidden={!open}>
        <li>
          <Link
            route="beyond.discoveries"
            aria-current={active === null ? 'page' : undefined}
            onClick={() => setOpen(false)}
          >
            All discoveries
          </Link>
        </li>
        {scopes.map((objective) => (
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
