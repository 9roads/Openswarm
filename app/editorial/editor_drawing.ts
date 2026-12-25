import type { DrawingBudget, DrawingLimits } from '#types/editor'

// Parse a small SVG subset into values for fixed React elements. Never keep
// provider markup, generic attribute maps or XML references in public data.
export default class EditorDrawing {
  static readonly cardLimits = Object.freeze({
    bytes: 2048,
    shapes: 32,
    minShapes: 1,
    commands: 64,
    width: 180,
    height: 120,
    strokeWidth: 1.5,
    filledRadius: 12,
    colors: Object.freeze(['none', '#171717', '#0062d6']),
  })
  static readonly coverLimits = Object.freeze({
    bytes: 8192,
    shapes: 112,
    minShapes: 3,
    commands: 192,
    width: 740,
    height: 430,
    strokeWidth: 10,
    filledRadius: 64,
    colors: Object.freeze([
      ...EditorDrawing.cardLimits.colors,
      '#ffffff',
      '#f29200',
      '#d93a2b',
      '#ffc94a',
      '#0b2a6b',
      '#7cc0f5',
    ]),
  })

  constructor(private readonly svg: string) {}

  asCard() {
    return this.#parse(EditorDrawing.cardLimits)
  }

  asCover() {
    return this.#parse(EditorDrawing.coverLimits)
  }

  #parse(limits: DrawingLimits) {
    this.#require(Buffer.byteLength(this.svg) <= limits.bytes)
    const root = /^<svg viewBox=(["'])0 0 (\d+ \d+)\1>([\s\S]*)<\/svg>$/.exec(this.svg.trim())
    this.#require(root && root[2] === `${limits.width} ${limits.height}`)
    const content = root[3].trim()
    const shapes = []
    const budget = { ...limits, left: limits.commands }
    const start = /<(circle|line|path|rect)/y
    const attribute = /\s+([a-z0-9-]+)\s*=\s*(["'])([^"'<>]*)\2/y
    const end = /\s*\/>\s*/y
    let index = 0
    while (index < content.length) {
      start.lastIndex = index
      const element = start.exec(content)
      this.#require(element && shapes.length < limits.shapes)
      index = start.lastIndex
      const attrs = new Map<string, string>()
      while (true) {
        attribute.lastIndex = index
        const match = attribute.exec(content)
        if (!match) break
        this.#require(!attrs.has(match[1]))
        attrs.set(match[1], match[3])
        index = attribute.lastIndex
      }
      end.lastIndex = index
      this.#require(end.test(content))
      index = end.lastIndex
      shapes.push(this.#shape(element[1], attrs, budget))
    }
    this.#require(shapes.length >= limits.minShapes)
    return { shapes }
  }

  #require(condition: unknown): asserts condition {
    if (!condition) throw new Error('Invalid editor illustration')
  }

  #number(value: string, max: number, min = 0) {
    this.#require(/^(?:\d{1,3}(?:\.\d{1,2})?|\.\d{1,2})$/.test(value))
    const n = Number(value)
    this.#require(n >= min && n <= max)
    return n
  }

  #path(data: string, budget: DrawingBudget) {
    // Explicit absolute commands keep every control point inside the viewBox.
    const parts = data.trim().split(/(?=[MLQCZ])/)
    budget.left -= parts.length
    this.#require(budget.left >= 0 && parts[0].startsWith('M'))
    let drawn = false
    const commands = parts.map((part) => {
      const op = part[0]
      const args = part.slice(1).trim()
      const points = args ? args.split(/[ ,]+/) : []
      const arity = op === 'Z' ? 0 : op === 'C' ? 6 : op === 'Q' ? 4 : 2
      this.#require(points.length === arity)
      if (op === 'L' || op === 'Q' || op === 'C') drawn = true
      return (
        op +
        points.map((n, i) => this.#number(n, i % 2 === 0 ? budget.width : budget.height)).join(' ')
      )
    })
    this.#require(drawn)
    return commands.join(' ')
  }

  #shape(tag: string, attrs: Map<string, string>, budget: DrawingBudget) {
    const { width, height, colors } = budget
    const take = (name: string, defaultValue?: string) => {
      const value = attrs.get(name) ?? defaultValue
      this.#require(value !== undefined)
      attrs.delete(name)
      return value
    }
    const stroke = take('stroke', '#171717').toLowerCase()
    const fill = take('fill', 'none').toLowerCase()
    this.#require(colors.includes(stroke) && colors.includes(fill))
    const strokeWidth = this.#number(take('stroke-width', '1'), budget.strokeWidth, 0.5)
    const opacity = this.#number(take('opacity', '1'), 1, 0.1)
    const dash = take('stroke-dasharray', '')
    this.#require(dash === '' || dash === '2 3' || dash === '3 3')
    this.#require(stroke !== 'none' || fill !== 'none')
    const style = { stroke, fill, strokeWidth, opacity, dash }

    if (tag === 'circle') {
      const cx = this.#number(take('cx'), width)
      const cy = this.#number(take('cy'), height)
      const r = this.#number(take('r'), Math.min(cx, width - cx, cy, height - cy), 0.5)
      this.#require(!attrs.size && (fill === 'none' || r <= budget.filledRadius))
      return { ...style, kind: 'circle' as const, cx, cy, r }
    }

    const panel = tag === 'rect' && fill === '#ffffff'
    let d: string
    if (tag === 'rect') {
      const x = this.#number(take('x'), width)
      const y = this.#number(take('y'), height)
      const w = this.#number(take('width'), width - x, 0.5)
      const h = this.#number(take('height'), height - y, 0.5)
      d = `M${x} ${y} L${x + w} ${y} L${x + w} ${y + h} L${x} ${y + h} Z`
    } else if (tag === 'line') {
      const x1 = this.#number(take('x1'), width)
      const y1 = this.#number(take('y1'), height)
      const x2 = this.#number(take('x2'), width)
      const y2 = this.#number(take('y2'), height)
      d = `M${x1} ${y1} L${x2} ${y2}`
    } else {
      d = this.#path(take('d'), budget)
    }
    this.#require(!attrs.size && (panel || fill === 'none'))
    return { ...style, kind: 'path' as const, d }
  }
}
