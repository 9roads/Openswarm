import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function readRegular(path, limit, minimum = 1) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size < minimum || stat.size > limit)
      throw new Error('Expected a regular file within the size limit')
    const bytes = Buffer.alloc(stat.size)
    if (readSync(fd, bytes) !== bytes.length) throw new Error('Incomplete file')
    return bytes
  } finally {
    closeSync(fd)
  }
}

export const runnerFiles = ['requirements.txt', 'search.mjs', 'runner.mjs', 'journal.mjs']

// Snapshot reviewed project files once so all batches use the bytes we hashed.
// Keep workspaces, environments and generated files outside the project.
export function readProject(root) {
  const files = new Map()
  let total = 0
  let entries = 0
  function visit(path, prefix, depth) {
    if (!lstatSync(path).isDirectory()) throw new Error('Expected a project directory')
    for (const name of readdirSync(path)) {
      if (name === '__pycache__') continue
      const relative = prefix + name
      const child = join(path, name)
      const stat = lstatSync(child)
      const packageFile = stat.isFile() && ['__init__.py', '__main__.py'].includes(name)
      if (
        ++entries > 64 ||
        depth > 4 ||
        relative.length > 240 ||
        (!packageFile && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(name)) ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ||
        name.endsWith('.')
      )
        throw new Error('Unexpected project path or too many entries')
      if (stat.isDirectory()) {
        visit(child, relative + '/', depth + 1)
        continue
      }
      if (!stat.isFile()) throw new Error('Expected regular project files')
      const bytes = readRegular(child, 128 * 1024, 0)
      total += bytes.length
      if (files.size >= 24 || total > 1024 * 1024) throw new Error('Project too large')
      files.set(relative, bytes)
    }
  }
  visit(root, 'research/', 1)
  if (!files.get('research/benchmark.py')?.length)
    throw new Error('Optional replay requires a nonempty benchmark.py in the project directory')
  // Same sorted [path, SHA-256] pairs as the mission's admitted research manifest.
  const source = digest(
    JSON.stringify([...files.keys()].sort().map((path) => [path, digest(files.get(path))]))
  )
  return { files, source }
}

// Optional local replay of a reviewed project. The server never executes it.
// A fresh working directory is not a security sandbox.
export function search(project, tiles) {
  if (!tiles.length || tiles.length > 16) throw new Error('Search 1 to 16 fields at a time')
  const program = `import os,runpy,sys
sys.path.insert(0, os.path.abspath("research"))
runpy.run_path("research/benchmark.py", run_name="__main__")`
  const cwd = mkdtempSync(join(tmpdir(), 'neptune-'))
  let raw
  try {
    for (const [path, bytes] of project.files) {
      const file = join(cwd, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, bytes, { flag: 'wx' })
    }
    mkdirSync(join(cwd, 'sky'))
    for (const { fits, ...info } of tiles) {
      if (!/^[A-T][0-9]{2}$/.test(info.id)) throw new Error('Invalid field')
      const path = join(cwd, 'sky', info.id)
      writeFileSync(path + '.json', JSON.stringify(info))
      writeFileSync(path + '.fits.gz', fits)
    }
    raw = execFileSync('python3', ['-IB', '-c', program, ...tiles.map((t) => t.id)], {
      cwd,
      env: {
        PATH: process.env.PATH,
        HOME: cwd,
        TMPDIR: cwd,
        CUDA_VISIBLE_DEVICES: process.env.CUDA_VISIBLE_DEVICES,
        HIP_VISIBLE_DEVICES: process.env.HIP_VISIBLE_DEVICES,
        ROCR_VISIBLE_DEVICES: process.env.ROCR_VISIBLE_DEVICES,
        OPENBLAS_NUM_THREADS: process.env.OPENBLAS_NUM_THREADS,
        OMP_NUM_THREADS: process.env.OMP_NUM_THREADS,
        MKL_NUM_THREADS: process.env.MKL_NUM_THREADS,
      },
      timeout: 45000,
      killSignal: 'SIGKILL',
      maxBuffer: 256 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    const reason = error.stderr?.toString().trim().split('\n').at(-1) || error.message
    throw new Error('Local search failed ' + JSON.stringify(reason.slice(0, 240)))
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
  return predictions(raw, tiles)
}

export function predictions(raw, tiles) {
  let output
  try {
    output = JSON.parse(raw)
  } catch {
    throw new Error('Expected a JSON object keyed by field on stdout.')
  }
  if (
    !output ||
    typeof output !== 'object' ||
    Array.isArray(output) ||
    Object.keys(output).length !== tiles.length
  )
    throw new Error('Return a list of tracks for every requested field')
  return tiles.flatMap((tile) => {
    const field = tile.id
    const tracks = output[field]
    if (!Array.isArray(tracks)) throw new Error('Missing or invalid tracks for ' + field)
    if (tracks.length > 3) throw new Error('Return at most 3 tracks per field')
    return tracks.map((measurements) => {
      validateTrack(measurements, tile)
      return { field, measurements }
    })
  })
}

function validateTrack(measurements, { frames, size }) {
  const seen = new Set()
  if (
    !Array.isArray(measurements) ||
    measurements.length < 3 ||
    measurements.length > frames.length
  )
    throw new Error('Supply at least three measurements')
  for (const p of measurements) {
    const frame = frames.find((f) => f.product === p?.product)
    if (
      !frame ||
      seen.has(p.product) ||
      !['detection', 'prediction', 'upper-limit', 'unusable'].includes(p.kind) ||
      !Number.isFinite(p.ra) ||
      p.ra < 0 ||
      p.ra > 360 ||
      !Number.isFinite(p.dec) ||
      Math.abs(p.dec) > 90 ||
      !Number.isFinite(p.sigma) ||
      p.sigma <= 0 ||
      ('flux' in p && !Number.isFinite(p.flux)) ||
      ('fluxError' in p && (!Number.isFinite(p.fluxError) || p.fluxError <= 0)) ||
      Object.keys(p).some(
        (k) => !['product', 'kind', 'ra', 'dec', 'sigma', 'flux', 'fluxError'].includes(k)
      )
    )
      throw new Error('Invalid archive measurement')
    const a = (p.ra - frame.centre[0]) * 3600,
      b = (p.dec - frame.centre[1]) * 3600
    const [x, y] = frame.inverse.map(([c, d, e, f, g, h]) =>
      Math.round(c + d * a + e * b + f * a * a + g * a * b + h * b * b)
    )
    if (x < 0 || x >= size || y < 0 || y >= size) throw new Error('Measurement outside product')
    if (p.kind === 'detection' || p.kind === 'upper-limit') {
      const bit = y * size + x
      if (!(Buffer.from(frame.valid, 'base64')[bit >> 3] & (1 << (bit % 8))))
        throw new Error('Measurement on masked pixel')
    }
    seen.add(p.product)
  }
}
