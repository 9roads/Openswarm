// Parse a small SVG subset into values for fixed React elements. Never keep
// provider markup, generic attribute maps or XML references in public data.
export const drawingLimits = { bytes: 2048, shapes: 32, commands: 64 }

function requireDrawing(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid editor illustration')
}

function number(value: string, max: number, min = 0) {
  requireDrawing(/^(?:\d{1,3}(?:\.\d{1,2})?|\.\d{1,2})$/.test(value))
  const n = Number(value)
  requireDrawing(n >= min && n <= max)
  return n
}

function paint(value: string) {
  const color = value.toLowerCase()
  requireDrawing(color === 'none' || color === '#171717' || color === '#0062d6')
  return color
}

function path(data: string, budget: { left: number }) {
  // Explicit absolute commands keep every control point inside the viewBox.
  const parts = data.trim().split(/(?=[MLQCZ])/)
  budget.left -= parts.length
  requireDrawing(budget.left >= 0 && parts[0].startsWith('M'))
  let drawn = false
  const commands = parts.map((part) => {
    const op = part[0]
    const args = part.slice(1).trim()
    const points = args ? args.split(/[ ,]+/) : []
    const arity = op === 'Z' ? 0 : op === 'C' ? 6 : op === 'Q' ? 4 : 2
    requireDrawing(points.length === arity)
    if (op === 'L' || op === 'Q' || op === 'C') drawn = true
    return op + points.map((n, i) => number(n, i % 2 === 0 ? 180 : 120)).join(' ')
  })
  requireDrawing(drawn)
  return commands.join(' ')
}

function shape(tag: string, attrs: Map<string, string>, budget: { left: number }) {
  function take(name: string, defaultValue?: string) {
    const value = attrs.get(name) ?? defaultValue
    requireDrawing(value !== undefined)
    attrs.delete(name)
    return value
  }
  const stroke = paint(take('stroke', '#171717'))
  const fill = paint(take('fill', 'none'))
  const strokeWidth = number(take('stroke-width', '1'), 1.5, 0.5)
  const opacity = number(take('opacity', '1'), 1, 0.1)
  const dash = take('stroke-dasharray', '')
  requireDrawing(dash === '' || dash === '2 3' || dash === '3 3')
  requireDrawing(stroke !== 'none' || fill !== 'none')
  const style = { stroke, fill, strokeWidth, opacity, dash }

  if (tag === 'circle') {
    const cx = number(take('cx'), 180)
    const cy = number(take('cy'), 120)
    const r = number(take('r'), Math.min(cx, 180 - cx, cy, 120 - cy), 0.5)
    requireDrawing(!attrs.size && (fill === 'none' || r <= 12))
    return { ...style, kind: 'circle' as const, cx, cy, r }
  }

  let d: string
  if (tag === 'rect') {
    const x = number(take('x'), 180)
    const y = number(take('y'), 120)
    const w = number(take('width'), 180 - x, 0.5)
    const h = number(take('height'), 120 - y, 0.5)
    d = `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`
  } else if (tag === 'line') {
    const x1 = number(take('x1'), 180)
    const y1 = number(take('y1'), 120)
    const x2 = number(take('x2'), 180)
    const y2 = number(take('y2'), 120)
    d = `M${x1} ${y1} L${x2} ${y2}`
  } else {
    d = path(take('d'), budget)
  }
  requireDrawing(!attrs.size && fill === 'none')
  return { ...style, kind: 'path' as const, d }
}

export const drawingValidator = {
  validate(svg: string) {
    requireDrawing(Buffer.byteLength(svg) <= drawingLimits.bytes)
    const root = /^<svg viewBox=(["'])0 0 180 120\1>([\s\S]*)<\/svg>$/.exec(svg.trim())
    requireDrawing(root)
    const content = root[2].trim()
    const shapes = []
    const budget = { left: drawingLimits.commands }
    const start = /<(circle|line|path|rect)/y
    const attribute = /\s+([a-z0-9-]+)\s*=\s*(["'])([^"'<>]*)\2/y
    const end = /\s*\/>\s*/y
    let index = 0
    while (index < content.length) {
      start.lastIndex = index
      const element = start.exec(content)
      requireDrawing(element && shapes.length < drawingLimits.shapes)
      index = start.lastIndex
      const attrs = new Map<string, string>()
      while (true) {
        attribute.lastIndex = index
        const match = attribute.exec(content)
        if (!match) break
        requireDrawing(!attrs.has(match[1]))
        attrs.set(match[1], match[3])
        index = attribute.lastIndex
      }
      end.lastIndex = index
      requireDrawing(end.test(content))
      index = end.lastIndex
      shapes.push(shape(element[1], attrs, budget))
    }
    requireDrawing(shapes.length)
    return { shapes }
  },
}
