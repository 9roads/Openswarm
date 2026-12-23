import orbits from './orbits.bin?url'
import { blue, orange } from './orbit_style'

// The solar system a visitor can turn: 8,609 known worlds beyond Neptune, the
// four outer planets and the Sun, moving on their real orbits.
//
// orbits.bin holds heliocentric J2000 ecliptic elements from the NASA/JPL
// Small-Body Database for 2026-12-17. Each record is 16 little-endian bytes:
// float32 axis in au, then uint16 eccentricity, inclination, node, argument of
// perihelion, mean anomaly and absolute magnitude.
const record = 16
const rad = Math.PI / 180
const turn = Math.PI * 2
const ink = '#171717'

type Elements = {
  axis: number
  eccentricity: number
  inclination: number
  node: number
  argument: number
}
export type Find = Elements & { name: string }
type Point = [number, number, number]
type Path = { major: Point; minor: Point; e: number; anomaly: number; motion: number }

// NASA/JPL Horizons, 2026-12-17.
const planets: (Elements & { name: string; anomaly: number })[] = [
  ['Jupiter', 5.203463, 0.048188, 1.3034, 100.5129, 273.7542, 118.2587],
  ['Saturn', 9.534343, 0.055156, 2.4874, 113.566, 339.4456, 286.605],
  ['Uranus', 19.257534, 0.047723, 0.7737, 74.0036, 92.8504, 262.0431],
  ['Neptune', 30.06368, 0.009628, 1.7693, 131.7466, 281.4424, 310.7809],
].map(([name, axis, eccentricity, inclination, node, argument, anomaly]) => ({
  name: String(name),
  axis: Number(axis),
  eccentricity: Number(eccentricity),
  inclination: Number(inclination),
  node: Number(node),
  argument: Number(argument),
  anomaly: Number(anomaly),
}))

function clamp(value: number, low = 0, high = 1) {
  return Math.min(high, Math.max(low, value))
}

function path(o: Elements, anomaly = 0): Path {
  const [cn, sn] = [Math.cos(o.node * rad), Math.sin(o.node * rad)]
  const [ci, si] = [Math.cos(o.inclination * rad), Math.sin(o.inclination * rad)]
  const [cw, sw] = [Math.cos(o.argument * rad), Math.sin(o.argument * rad)]
  const a = o.axis
  const b = a * Math.sqrt(1 - o.eccentricity ** 2)
  return {
    major: [a * (cn * cw - sn * sw * ci), a * (sn * cw + cn * sw * ci), a * sw * si],
    minor: [b * (-cn * sw - sn * cw * ci), b * (-sn * sw + cn * cw * ci), b * cw * si],
    e: o.eccentricity,
    anomaly: anomaly * rad,
    motion: turn / a ** 1.5,
  }
}

function place(o: Path, years: number): Point {
  let mean = o.anomaly + o.motion * years
  mean -= turn * Math.round(mean / turn)
  let angle = mean + (mean < 0 ? -0.85 : 0.85) * o.e
  for (let i = 0; i < 8; i++)
    angle -= (angle - o.e * Math.sin(angle) - mean) / (1 - o.e * Math.cos(angle))
  const [x, y] = [Math.cos(angle) - o.e, Math.sin(angle)]
  return [0, 1, 2].map((i) => o.major[i] * x + o.minor[i] * y) as Point
}

const camera = `#version 300 es
precision highp float;
uniform mat3 view;
uniform vec4 lens; // focal length, distance, centre
uniform vec4 page; // width, height, pixel ratio, years
vec3 look(vec3 p) { vec3 v = p * view; v.z += lens.y; return v; }
vec2 spot(vec3 v) { return lens.zw + vec2(v.x, -v.y) * lens.x / v.z; }
vec4 clip(vec2 s) { return vec4(s.x / page.x * 2.0 - 1.0, 1.0 - s.y / page.y * 2.0, 0.0, 1.0); }`

const worlds = [
  `${camera}
layout(location = 0) in vec4 major;
layout(location = 1) in vec4 minor;
layout(location = 2) in vec2 rate;
uniform vec2 dot;
out vec2 shape;
void main() {
  float mean = minor.w + rate.x * page.w, e = major.w;
  mean -= 6.2831853 * round(mean / 6.2831853);
  float angle = mean + (mean < 0.0 ? -0.85 : 0.85) * e;
  for (int i = 0; i < 7; i++) angle -= (angle - e * sin(angle) - mean) / (1.0 - e * cos(angle));
  vec3 v = look(major.xyz * (cos(angle) - e) + minor.xyz * sin(angle));
  if (v.z < lens.y * 0.08) { gl_Position = vec4(2.0); return; }
  float near = lens.y / v.z;
  float real = dot.x * rate.y * clamp(near, 0.5, 2.4) * page.z, drawn = max(real, 0.7);
  shape = vec2(drawn, dot.y * clamp(0.2 + 0.8 * near, 0.25, 1.0) * real * real / drawn / drawn);
  gl_PointSize = 2.0 * drawn + 2.0;
  gl_Position = clip(spot(v));
}`,
  `#version 300 es
precision highp float;
in vec2 shape;
uniform vec3 colour;
out vec4 result;
void main() {
  float edge = shape.x + 0.5 - length(gl_PointCoord - 0.5) * (2.0 * shape.x + 2.0);
  float a = shape.y * clamp(edge, 0.0, 1.0);
  result = vec4(colour * a, a);
}`,
]

const rings = [
  `${camera}
uniform vec4 major;
uniform vec4 minor;
uniform vec2 pen; // width, opacity
layout(location = 0) in vec2 corner;
out float across;
out float fade;
vec3 on(float t) {
  float angle = t * 6.2831853;
  return look(major.xyz * (cos(angle) - major.w) + minor.xyz * sin(angle));
}
void main() {
  vec3 here = on(corner.x);
  vec2 along = spot(on(corner.x + 0.002)) - spot(on(corner.x - 0.002));
  vec2 side = vec2(-along.y, along.x) / max(length(along), 1e-4);
  float reach = pen.x * 0.5 + 1.0 / page.z;
  across = corner.y * reach * page.z;
  fade = smoothstep(0.06, 0.3, here.z / lens.y);
  gl_Position = here.z < lens.y * 0.05 ? vec4(2.0) : clip(spot(here) + side * corner.y * reach);
}`,
  `#version 300 es
precision highp float;
in float across;
in float fade;
uniform vec2 pen;
uniform vec3 colour;
uniform vec4 page;
out vec4 result;
void main() {
  float a = pen.y * fade * clamp(pen.x * 0.5 * page.z + 0.5 - abs(across), 0.0, 1.0);
  result = vec4(colour * a, a);
}`,
]

function compile(gl: WebGL2RenderingContext, [vertex, fragment]: string[]) {
  const program = gl.createProgram()
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(program) ?? 'The sky did not compile')
  return { program, at: (name: string) => gl.getUniformLocation(program, name) }
}

function upload(gl: WebGL2RenderingContext, values: Float32Array<ArrayBuffer>, sizes: number[]) {
  const array = gl.createVertexArray()
  gl.bindVertexArray(array)
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW)
  const stride = sizes.reduce((sum, size) => sum + size) * 4
  let offset = 0
  for (const [i, size] of sizes.entries()) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset)
    offset += size * 4
  }
  return array
}

function decode(file: ArrayBuffer) {
  const view = new DataView(file)
  const count = Math.floor(file.byteLength / record)
  const values = new Float32Array(count * 10)
  for (let i = 0; i < count; i++) {
    const [e, inclination, node, argument, anomaly, magnitude] = Array.from({ length: 6 }, (_, k) =>
      view.getUint16(i * record + 4 + k * 2, true)
    )
    const axis = view.getFloat32(i * record, true)
    const o = path(
      {
        axis,
        eccentricity: e / 65535,
        inclination: (inclination / 65535) * 180,
        node: (node / 65536) * 360,
        argument: (argument / 65536) * 360,
      },
      (anomaly / 65536) * 360
    )
    const h = magnitude / 1000 - 5
    const size = 0.86 + 1.9 * clamp((8.2 - h) / 8.5) ** 1.5 - 0.22 * clamp((h - 8) / 2)
    values.set([...o.major, o.e, ...o.minor, o.anomaly, o.motion, size], i * 10)
  }
  return { values, count }
}

function rgb(hex: string) {
  return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255) as Point
}

// Beside the words on a wide card, below them on a phone.
function frame(width: number, height: number) {
  if (width <= 640) return { span: 54, x: 0.5, y: 0.5 }
  const narrow = width < 800
  return {
    span: (height * (narrow ? 116 : 95)) / Math.min(970, width),
    x: narrow ? 0.775 : 0.745,
    y: 0.49,
  }
}

export async function mount(box: HTMLElement, finds: Find[], onTouch: () => void) {
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { antialias: true, premultipliedAlpha: true })
  if (!gl) throw new Error('WebGL2 is unavailable')
  const response = await fetch(orbits)
  if (!response.ok) throw new Error('The orbits did not load')
  const known = decode(await response.arrayBuffer())
  const programs = { worlds: compile(gl, worlds), rings: compile(gl, rings) }
  const points = upload(gl, known.values, [4, 4, 2])
  const steps = 360
  const strip = upload(
    gl,
    new Float32Array(
      Array.from({ length: steps + 1 }, (_, i) => [i / steps, -1, i / steps, 1]).flat()
    ),
    [2]
  )

  function label(text: string, find = false) {
    const element = document.createElement('span')
    element.className = 'bn-sky-label'
    element.textContent = text
    if (find) element.dataset.find = 'true'
    box.append(element)
    return element
  }
  const outer = planets.map((p) => ({ ...p, path: path(p, p.anomaly), color: ink }))
  const neptune = outer[3]
  const names = { sun: label('Sun'), neptune: label('Neptune') }
  const found = finds.map((f) => ({ path: path(f), label: label(f.name, true) }))
  const discs = [...outer.map(() => ink), orange, ...found.map(() => blue)].map((color) => {
    const element = document.createElement('i')
    element.style.background = color
    box.append(element)
    return element
  })
  box.prepend(canvas)

  // A visitor who asked for less motion gets a still model that still turns by hand.
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const now = { azimuth: 172, elevation: 30, span: 54, x: 0.5, y: 0.5 }
  const goal = { ...now }
  let [width, height, ratio] = [0, 0, 1]
  let [years, clock, spin, last, request] = [0, 0, 0, 0, 0]
  let visible = true
  let touched = false
  let held: { x: number; y: number; time: number } | null = null

  function draw() {
    const [az, el, roll] = [now.azimuth * rad, clamp(now.elevation, 2, 88) * rad, -8 * rad]
    const [ca, sa, ce, se] = [Math.cos(az), Math.sin(az), Math.cos(el), Math.sin(el)]
    const [cr, sr] = [Math.cos(roll), Math.sin(roll)]
    const flat = [-sa, ca, 0]
    const rise = [-se * ca, -se * sa, ce]
    const right = flat.map((v, i) => v * cr + rise[i] * sr)
    const up = rise.map((v, i) => v * cr - flat[i] * sr)
    const ahead = [-ce * ca, -ce * sa, -se]
    const short = Math.min(width, height)
    const focal = height / 2 / Math.tan(17 * rad)
    const scale = short / 2 / now.span
    const distance = focal / scale
    const [cx, cy] = [now.x * width, now.y * height]
    function project(p: Point) {
      const along = (axis: number[]) => p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2]
      const z = along(ahead) + distance
      return { x: cx + (along(right) * focal) / z, y: cy - (along(up) * focal) / z }
    }
    const close = clamp(Math.log(scale / 0.45) / Math.log(20))
    const size = (0.5 + 0.35 * close) * Math.max(1, short / 640) ** 0.6

    gl!.viewport(0, 0, canvas.width, canvas.height)
    gl!.clear(gl!.COLOR_BUFFER_BIT)
    gl!.enable(gl!.BLEND)
    gl!.blendFunc(gl!.ONE, gl!.ONE_MINUS_SRC_ALPHA)
    function pick({ program, at }: ReturnType<typeof compile>) {
      gl!.useProgram(program)
      gl!.uniformMatrix3fv(at('view'), false, [...right, ...up, ...ahead])
      gl!.uniform4f(at('lens'), focal, distance, cx, cy)
      gl!.uniform4f(at('page'), width, height, ratio, years)
    }
    pick(programs.rings)
    gl!.bindVertexArray(strip)
    for (const { o, pen, color } of [
      ...outer.map((p) => ({ o: p.path, pen: [1, p === neptune ? 0.5 : 0.17], color: ink })),
      ...found.map((f) => ({ o: f.path, pen: [1.2, 0.55], color: blue })),
    ]) {
      const { at } = programs.rings
      gl!.uniform4f(at('major'), ...o.major, o.e)
      gl!.uniform4f(at('minor'), ...o.minor, 0)
      gl!.uniform2f(at('pen'), pen[0], pen[1])
      gl!.uniform3f(at('colour'), ...rgb(color))
      gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, (steps + 1) * 2)
    }
    pick(programs.worlds)
    gl!.bindVertexArray(points)
    gl!.uniform2f(programs.worlds.at('dot'), size, 0.085 + 0.83 * close ** 1.4)
    gl!.uniform3f(programs.worlds.at('colour'), ...rgb(ink))
    gl!.drawArrays(gl!.POINTS, 0, known.count)

    // The planets, the Sun and the finds are elements, so they stay sharp.
    const far = clamp(((short / 2) * (30 / now.span)) / 90, 0.25, 1)
    const sun = project([0, 0, 0])
    const dots = [
      ...outer.map((p) => ({
        ...project(place(p.path, years)),
        r: (p === neptune ? 3.4 : 2.4) * far,
      })),
      { ...sun, r: 3 + 1.6 * far },
      ...found.map((f) => ({ ...project(place(f.path, years)), r: 4 })),
    ]
    for (const [i, { x, y, r }] of dots.entries()) {
      discs[i].style.width = discs[i].style.height = 2 * r + 'px'
      discs[i].style.transform = `translate(${x - r}px,${y - r}px)`
    }
    function put(element: HTMLElement, { x, y }: { x: number; y: number }) {
      element.style.transform = `translate(${x + 10}px,${y - 10}px)`
    }
    put(names.sun, sun)
    put(names.neptune, dots[3])
    const apart = Math.hypot(sun.x - dots[3].x, sun.y - dots[3].y)
    const crowd = found.map((_, i) => {
      const { x, y } = dots[outer.length + 1 + i]
      return Math.hypot((x - dots[3].x - 40) / 2.5, y - dots[3].y)
    })
    names.neptune.style.opacity = String(clamp((Math.min(apart, ...crowd) - 22) / 14))
    for (const [i, f] of found.entries()) put(f.label, dots[outer.length + 1 + i])
  }

  function tick(time: number) {
    request = 0
    const elapsed = Math.min(0.05, (time - last) / 1000 || 0)
    last = time
    if (!still) {
      years += 0.2 * elapsed
      if (!held) {
        goal.azimuth += (spin - 0.9) * elapsed
        spin *= Math.exp(-2.5 * elapsed)
        if (!touched) {
          clock += elapsed
          goal.elevation = 30 + 5 * Math.sin((clock / 60) * turn)
        }
      }
    }
    const follow = still || held ? 1 : 1 - Math.exp(-5 * elapsed)
    now.azimuth += (goal.azimuth - now.azimuth) * follow
    now.elevation += (goal.elevation - now.elevation) * follow
    if (width && height) draw()
    if (!still) ask()
  }
  function ask() {
    if (!request && visible && !document.hidden) request = requestAnimationFrame(tick)
  }
  function touch() {
    if (touched) return
    touched = true
    onTouch()
  }
  function tilt(by: number) {
    goal.elevation = clamp(goal.elevation + by, 4, 86)
  }

  const resizer = new ResizeObserver(() => {
    width = box.clientWidth
    height = box.clientHeight
    ratio = Math.min(2, window.devicePixelRatio || 1)
    canvas.width = width * ratio
    canvas.height = height * ratio
    Object.assign(now, frame(width, height))
    ask()
  })
  resizer.observe(box)
  const watcher = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    ask()
  })
  watcher.observe(box)

  const stop = new AbortController()
  const { signal } = stop
  document.addEventListener('visibilitychange', ask, { signal })
  box.addEventListener(
    'pointerdown',
    (event) => {
      held = { x: event.clientX, y: event.clientY, time: event.timeStamp }
      spin = 0
      touch()
      box.setPointerCapture(event.pointerId)
    },
    { signal }
  )
  box.addEventListener(
    'pointermove',
    (event) => {
      if (!held) return
      const by = (held.x - event.clientX) * 0.3
      const seconds = Math.max(8, event.timeStamp - held.time) / 1000
      goal.azimuth += by
      tilt((event.clientY - held.y) * 0.25)
      spin = clamp(by / seconds, -60, 60)
      held = { x: event.clientX, y: event.clientY, time: event.timeStamp }
      ask()
    },
    { signal }
  )
  for (const type of ['pointerup', 'pointercancel'] as const)
    box.addEventListener(
      type,
      () => {
        held = null
        ask()
      },
      { signal }
    )
  box.addEventListener(
    'keydown',
    (event) => {
      const side = { ArrowLeft: 12, ArrowRight: -12 }[event.key] ?? 0
      const lift = { ArrowUp: 8, ArrowDown: -8 }[event.key] ?? 0
      if (!side && !lift) return
      event.preventDefault()
      touch()
      goal.azimuth += side
      tilt(lift)
      ask()
    },
    { signal }
  )

  return function destroy() {
    cancelAnimationFrame(request)
    stop.abort()
    resizer.disconnect()
    watcher.disconnect()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    box.replaceChildren()
  }
}
