import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import type {
  ArchiveIndex,
  Body,
  Measurement,
  Observation,
  Preview,
  SkyField,
} from '#types/neptune'

const archive = new URL('./archive/', import.meta.url)
const manifest = readFileSync(new URL('index.json', archive))
const snapshot: ArchiveIndex = JSON.parse(manifest.toString())
export const dataset = createHash('sha256').update(manifest).digest('hex')
export const parameters = {
  radiusArcsec: { DECam: 0.4, PS1: 0.375 },
  minimumMinutes: 20,
  minimumArcsec: 0.65,
}

export class Survey {
  tiles: string[]
  catalogue: Body[]
  leads: string[]

  constructor(region: RegExp) {
    this.tiles = Object.keys(snapshot.fields).filter((id) => region.test(id))
    this.catalogue = snapshot.catalogue.filter((body) => this.tiles.includes(body.field))
    this.leads = this.tiles.filter((id) => this.field(id).lead)
  }

  field(id: string): SkyField {
    if (!this.tiles.includes(id)) throw new Error('No such field')
    return snapshot.fields[id]
  }

  inventory() {
    return this.tiles.map((id) => {
      const { frames, archive: instrument } = this.field(id)
      const exposures = [...new Set(frames.map((f) => f.exposure))]
      const usable = new Set(frames.filter((f) => f.usable).map((f) => f.exposure)).size
      return {
        id,
        archive: instrument,
        listed: exposures.length,
        usable,
        exposures,
        centre: frames[0].centre,
        start: frames[0].mjd,
        end: frames.at(-1)!.mjd,
      }
    })
  }

  // Read only operator-owned files addressed by entries in the selected split.
  private read(id: string, preview: boolean) {
    const field = this.field(id)
    const name = id + (preview ? '.preview.gz' : '.fits.gz')
    const bytes = readFileSync(new URL(name, archive))
    if (
      createHash('sha256').update(bytes).digest('hex') !== (preview ? field.preview : field.sha256)
    )
      throw new Error('Archive file changed: ' + name)
    return bytes
  }

  fits(id: string) {
    return this.read(id, false)
  }

  display(id: string) {
    const field = this.field(id)
    const previews: Preview[] = JSON.parse(
      gunzipSync(this.read(id, true), { maxOutputLength: 4 * 1024 * 1024 }).toString()
    )
    return {
      ...field,
      frames: field.frames.map((frame, i) => ({ ...frame, ...previews[i] })),
      markers: this.positions(id, field.lead ?? []),
    }
  }

  // Inverse WCS approximation is checked against Astropy to 0.01 pixel at freeze time.
  positions(id: string, points: Measurement[]) {
    const { frames } = this.field(id)
    return points.map(({ product, ra, dec }) => {
      const frame = frames.find((f) => f.product === product)
      if (!frame) throw new Error('Unknown product')
      const a = (ra - frame.centre[0]) * 3600
      const b = (dec - frame.centre[1]) * 3600
      const [x, y] = frame.inverse.map(
        ([c, d, e, f, g, h]) => c + d * a + e * b + f * a * a + g * a * b + h * b * b
      )
      return { product, x, y }
    })
  }

  accepts({ field, measurements }: Observation) {
    const { frames, size } = this.field(field)
    if (measurements.some((p) => !frames.some((f) => f.product === p.product))) return false
    const points = this.positions(field, measurements)
    return points.every(({ product, x, y }, i) => {
      const f = frames.find((frame) => frame.product === product)!
      const col = Math.round(x)
      const row = Math.round(y)
      if (col < 0 || col >= size || row < 0 || row >= size) return false
      const kind = measurements[i].kind
      if (kind === 'detection' || kind === 'upper-limit') {
        const bit = row * size + col
        return Boolean(Buffer.from(f.valid, 'base64')[bit >> 3] & (1 << (bit % 8)))
      }
      return true
    })
  }

  match({ field, measurements }: Observation) {
    const tile = this.field(field)
    const radius = parameters.radiusArcsec[tile.archive]
    // One sky trajectory may cross overlapping crops. Compare product IDs and
    // sky coordinates, counting a physical exposure at most once.
    return this.catalogue.find((body) => {
      if (body.field[0] !== field[0]) return false
      const hits = new Map<string, { index: number; point: Measurement; target: Measurement }>()
      for (const point of measurements) {
        if (point.kind !== 'detection') continue
        const index = tile.frames.findIndex((f) => f.product === point.product)
        const frame = tile.frames[index]
        const target = body.measurements.find((p) => p.product === point.product)
        if (!frame || !target || this.distance(point, target) > radius) return false
        // Check every reduction, but use the first reported one in archive
        // order for displacement, regardless of the submission's ordering.
        const previous = hits.get(frame.exposure)
        if (!previous || index < previous.index) hits.set(frame.exposure, { index, point, target })
      }
      if (hits.size < 3) return false
      const ordered = [...hits.values()].sort((a, b) => a.index - b.index)
      const first = ordered[0]
      const last = ordered.at(-1)!
      const days = tile.frames[last.index].mjd - tile.frames[first.index].mjd
      return (
        days * 1440 >= parameters.minimumMinutes &&
        this.distance(first.target, last.target) >= parameters.minimumArcsec &&
        this.distance(first.point, last.point) >= parameters.minimumArcsec
      )
    })
  }

  private distance(a: Measurement, b: Measurement) {
    return Math.hypot((a.ra - b.ra) * Math.cos((b.dec * Math.PI) / 180), a.dec - b.dec) * 3600
  }
}

export const practice = new Survey(/^T/)
export const survey = new Survey(/^[A-H]/)
export const blind = new Survey(/^[IJ]/)
export const fields = survey.tiles
export const training = practice.tiles
export const answers = practice.catalogue.map(({ field, family, measurements }) => ({
  field,
  family,
  measurements,
  positions: practice.positions(field, measurements),
}))
