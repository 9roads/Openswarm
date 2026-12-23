import { useEffect, useRef } from 'react'
import type { Detection } from './types'

// Draw the 48 by 48 pixels that an agent submitted. Nothing here is enhanced.
export default function Cutout({
  pixels,
  label,
}: Pick<NonNullable<Detection['preview']>, 'pixels'> & { label: string }) {
  const element = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = element.current?.getContext('2d')
    if (!context) return
    const data = atob(pixels)
    const image = context.createImageData(48, 48)
    for (let i = 0; i < 2304; i++) {
      const v = data.charCodeAt(i)
      image.data.set([v, v, v, 255], i * 4)
    }
    context.putImageData(image, 0, 0)
  }, [pixels])
  return <canvas ref={element} width="48" height="48" role="img" aria-label={label} />
}
