import { DirectedGraph } from 'graphology'
import Sigma from 'sigma'
import { pathCurvedS, pathLine } from 'sigma/rendering'
import type { Research } from './research_graph'

const origin = 'mission'

// The cloud is one clickable point. Its stars are decoration, drawn once.
function paintGalaxy(canvas: HTMLCanvasElement, blue: string, ink: string) {
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  let seed = 42
  function random() {
    seed = (1664525 * seed + 1013904223) >>> 0
    return seed / 4294967296
  }
  ctx.reset()
  ctx.translate(300, 240)
  ctx.rotate(-0.45)
  for (let i = 0; i < 1800; i++) {
    const radius = 265 * random() ** 1.4
    const arm = ((i % 3) * 2 * Math.PI) / 3
    const theta = arm + radius * 0.019 + (random() - 0.5) * (i % 4 ? 1.1 : 6)
    const x = radius * Math.cos(theta) + 32 * (random() - 0.5)
    const y = radius * Math.sin(theta) * 0.63 + 48 * (random() - 0.5)
    ctx.fillStyle = i % 3 ? blue : ink
    ctx.globalAlpha = (0.32 + 0.68 * random()) * (1 - radius / 435)
    ctx.beginPath()
    ctx.arc(x, y, 1.1 + 2.6 * random() ** 3, 0, Math.PI * 2)
    ctx.fill()
  }
}

// Kahn's algorithm keeps sources to the left even when timestamps tie.
// Sort each generation around the mean position of its immediate parents.
function layout(reports: Research, colors: CSSStyleDeclaration) {
  const ink = colors.getPropertyValue('--ink').trim()
  const grey = colors.getPropertyValue('--grey').trim()
  const graph = new DirectedGraph()
  const rank = new Map<string, number>()
  const pending = new Map<string, number>()
  const queue: string[] = []
  const layers: string[][] = []
  for (const r of reports.toReversed()) {
    graph.addNode(r.oid, {
      label: r.label.length > 26 ? r.label.slice(0, 24) + '…' : r.label,
      scope: r.scope,
    })
    pending.set(r.oid, r.sources.length)
    if (!r.sources.length) queue.push(r.oid)
  }
  for (const r of reports) for (const source of r.sources) graph.addDirectedEdge(source, r.oid)
  for (const id of queue) {
    const i = rank.get(id) ?? 0
    layers[i] ??= []
    layers[i].push(id)
    graph.forEachOutNeighbor(id, (child) => {
      rank.set(child, Math.max(rank.get(child) ?? 0, i + 1))
      const remaining = pending.get(child)! - 1
      pending.set(child, remaining)
      if (!remaining) queue.push(child)
    })
  }
  if (queue.length !== reports.length) throw new Error('Invalid research graph')
  // Break up very broad generations (including standalone reports) without
  // ever moving a source past its descendants.
  const width = Math.max(6, Math.ceil(Math.sqrt(queue.length) * 1.8))
  const columns = layers.flatMap((layer) => {
    const chunks = Math.ceil(layer.length / width)
    const stride = Math.ceil(layer.length / chunks)
    return Array.from({ length: chunks }, (_, i) => layer.slice(i * stride, (i + 1) * stride))
  })
  const rows = columns.reduce((max, layer) => Math.max(max, layer.length), 1)
  const scale = Math.min(1, (100 / reports.length) ** 0.34)
  columns.forEach((layer, i) => {
    const score = new Map<string, number>()
    for (const id of layer) {
      const parents = graph.inNeighbors(id)
      score.set(
        id,
        parents.reduce((sum, key) => sum + graph.getNodeAttribute(key, 'y'), 0) /
          (parents.length || 1)
      )
    }
    layer.sort(
      (a, b) =>
        score.get(a)! - score.get(b)! ||
        graph.getNodeAttribute(a, 'scope').localeCompare(graph.getNodeAttribute(b, 'scope'))
    )
    layer.forEach((id, j) => {
      const degree = graph.degree(id)
      const spread = Math.sqrt(layer.length / rows)
      const x =
        (i + (layer.length > 3 ? 0.22 * Math.sin(13 * i + 2.4 * j) : 0)) /
        Math.max(columns.length - 1, 1)
      const y = layer.length === 1 ? score.get(id)! : (j / (layer.length - 1) - 0.5) * spread
      graph.mergeNodeAttributes(id, {
        x,
        y,
        position: x,
        radius: Math.max(0.65, scale * (1.55 + Math.min(4.5, degree * 1.15))),
        color: degree > 2 ? ink : grey,
      })
    })
  })
  return graph
}

export function mount(
  box: HTMLDivElement,
  reports: Research,
  initial: string,
  select: (id: string) => void,
  anchor: HTMLDivElement,
  dependents: string[]
) {
  const colors = getComputedStyle(box)
  const blue = colors.getPropertyValue('--blue').trim()
  const graph = layout(reports, colors)
  const galaxy = anchor.querySelector('canvas')
  if (galaxy) paintGalaxy(galaxy, blue, colors.getPropertyValue('--ink').trim())

  // Connect starts after layout so guides never affect report positions or counts.
  graph.addNode(origin, { position: 0, y: 0, radius: 3, color: blue })
  for (const id of dependents) graph.addDirectedEdge(origin, id)
  for (const { oid } of reports) {
    if (!graph.inDegree(oid)) graph.addDirectedEdge(origin, oid, { guide: true })
  }
  const duration = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 240
  const aspect = () => Math.max(0.4, (box.clientWidth - 110) / (box.clientHeight - 100))
  let lastWidth = 0
  let lastHeight = 0
  function position() {
    lastWidth = box.clientWidth
    lastHeight = box.clientHeight
    const width = aspect()
    const inset = Math.min(0.4, 0.21 + 60 / lastWidth)
    const sizeScale = Math.min(1, Math.sqrt(lastWidth / 960))
    graph.updateEachNodeAttributes(
      (id, attributes) => ({
        ...attributes,
        x: (id === origin ? inset * 0.29 : inset + attributes.position * (1 - inset)) * width,
        size: attributes.radius * sizeScale,
      }),
      { attributes: ['x', 'size'] }
    )
  }
  position()
  let current = ''
  const path =
    graph.size > 12000
      ? pathLine()
      : pathCurvedS({ orientation: 'horizontal', segments: graph.size > 3000 ? 6 : 18 })
  const renderer = new Sigma(graph, box, {
    settings: {
      renderLabels: true,
      hideLabelsOnMove: graph.size > 3000,
      itemSizesReference: 'screen',
      autoRescaleContent: 'positions',
      stagePadding: 38,
      gestureTarget: 'shared',
      sharedGestureWheelMessage: 'Hold Ctrl and scroll to zoom',
      sharedGestureAppleWheelMessage: 'Hold ⌘ and scroll to zoom',
      sharedGestureTouchMessage: 'Move the map with two fingers',
      enableCameraRotation: false,
      minCameraRatio: 0.001,
      maxCameraRatio: 3,
      minEdgeThickness: 0.45,
      nodePickingPadding: 5,
      labelRenderedSizeThreshold: 8,
      labelDensity: 0.8,
      labelGridCellSize: 88,
      zoomToSizeRatioFunction: (ratio) => ratio ** 0.36,
    },
    primitives: { edges: { paths: [path] } },
    styles: {
      nodes: {
        size: { attribute: 'size' },
        color: { attribute: 'color' },
        label: { attribute: 'label' },
        labelPosition: 'below',
        labelSize: 13,
        labelFont: 'Geist Variable',
        labelColor: colors.getPropertyValue('--ink').trim(),
      },
      edges: {
        path: path.name,
        size: graph.size > 3000 ? 0.6 : 1.15,
        color: colors.getPropertyValue('--grey').trim(),
        opacity: graph.size > 3000 ? 0.18 : 0.44,
      },
    },
    nodeReducer: (id, _data, attrs, state) => {
      if (id === origin) return {}
      if (id === current || state.isHovered)
        return {
          color: blue,
          size: Math.max(6, attrs.size),
          labelColor: blue,
          labelVisibility: 'visible',
          zIndex: 2,
          backdropArea: 'label',
          backdropVisibility: 'visible',
          backdropColor: '#ffffff',
          backdropPadding: 4,
        }
      if (state.isHighlighted) return { color: blue, zIndex: 1 }
      return {}
    },
    edgeReducer: (_, _data, _attrs, state) =>
      state.isHighlighted ? { color: blue, opacity: 0.9, size: 1.65, zIndex: 1 } : {},
  })
  function frame() {
    renderer.setCustomBBox({ x: [0, aspect()], y: [-0.5, 0.5] })
    renderer.refresh()
  }
  frame()
  const camera = renderer.getCamera()
  const marker = document.createElement('span')
  marker.className = 'bn-marker'
  box.append(marker)
  function draw() {
    const center = renderer.framedGraphToViewport(renderer.getNodeDisplayData(origin)!)
    anchor.style.left = center.x + 'px'
    anchor.style.top = center.y + 'px'
    const point = renderer.getNodeDisplayData(current)
    if (!point) return
    const { x, y } = renderer.framedGraphToViewport(point)
    const radius = renderer.scaleSize(point.size) + 4
    marker.style.cssText =
      'left:' + x + 'px;top:' + y + 'px;width:' + radius * 2 + 'px;height:' + radius * 2 + 'px'
    return { x, y }
  }
  renderer.on('afterRender', draw)
  function focus(id: string) {
    const node = renderer.getNodeDisplayData(id)
    if (!node) return
    void camera.animate({ x: node.x, y: node.y, ratio: Math.min(camera.ratio, 0.32) }, { duration })
  }
  let branch: string[] = []
  let links: string[] = []
  function highlight(id: string) {
    if (current === id) return
    renderer.setNodesState(branch, { isHighlighted: false })
    renderer.setEdgesState(links, { isHighlighted: false })
    current = id
    const upstream = new Set([id])
    links = graph.outEdges(id)
    for (const child of upstream)
      graph.forEachInEdge(child, (edge, data, source) => {
        if (data.guide) return
        upstream.add(source)
        links.push(edge)
      })
    branch = [...upstream, ...graph.outNeighbors(id)]
    renderer.setNodesState(branch, { isHighlighted: true })
    renderer.setEdgesState(links, { isHighlighted: true })
    const point = draw()
    if (
      point &&
      (point.x < 0 || point.y < 0 || point.x > box.clientWidth || point.y > box.clientHeight)
    )
      focus(id)
  }
  function fit() {
    camera.setState({ ratio: 1, x: 0.5, y: 0.5 })
  }
  const resize = new ResizeObserver(() => {
    if (lastWidth === box.clientWidth && lastHeight === box.clientHeight) return
    position()
    frame()
    fit()
  })
  resize.observe(box)
  renderer.on('clickNode', ({ node }) => {
    if (node === origin) return
    select(node)
  })
  renderer.on('enterNode', ({ node }) => {
    if (node === origin) return
    box.style.cursor = 'pointer'
  })
  renderer.on('leaveNode', () => {
    box.style.cursor = 'grab'
  })
  fit()
  highlight(initial)
  return {
    highlight,
    focus,
    fit,
    zoom: (closer: boolean) =>
      closer ? camera.zoomIn({ duration }) : camera.zoomOut({ duration }),
    destroy() {
      resize.disconnect()
      renderer.kill()
      marker.remove()
    },
  }
}

export type MapControls = ReturnType<typeof mount>
