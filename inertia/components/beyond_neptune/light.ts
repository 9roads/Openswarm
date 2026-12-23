import type { PointerEvent } from 'react'

// The light on a main button rests in the middle and follows the pointer.
// The look is in beyond.css under .bn-cta.
const light = {
  onPointerMove(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === 'touch') return
    const { left, width } = event.currentTarget.getBoundingClientRect()
    const x = Math.round(((event.clientX - left) / width) * 100)
    event.currentTarget.style.setProperty('--x', x + '%')
  },
  onPointerLeave(event: PointerEvent<HTMLElement>) {
    event.currentTarget.style.removeProperty('--x')
  },
}

export default light
