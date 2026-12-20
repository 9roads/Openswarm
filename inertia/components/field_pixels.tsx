import { useEffect, useRef } from 'react'
import type { Route } from '@generated/registry'

type Field = Route.Response<'neptune.field'>

export default function FieldPixels({ tile, index }: { tile: Field; index: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const context = canvas.current?.getContext('2d')
    if (!context) return
    const pixels = atob(tile.frames[index].pixels)
    const image = context.createImageData(tile.size, tile.size)
    for (let i = 0; i < pixels.length; i++) {
      const value = (pixels.charCodeAt(i) - 34) * 1.65
      image.data.set(
        pixels.charCodeAt(i) === 0 ? [4, 5, 8, 255] : [value + 5, value + 8, value + 18, 255],
        i * 4
      )
    }
    context.putImageData(image, 0, 0)
  }, [tile, index])
  return (
    <canvas
      aria-label={`${tile.archive} field ${tile.id}, product ${index + 1}`}
      role="img"
      ref={canvas}
      width={tile.size}
      height={tile.size}
    />
  )
}
