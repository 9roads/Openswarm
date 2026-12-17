import { digest } from '#lib/protocol'

import type { Field } from '#types/tracklets'
const toy: Field = {
  a: { frame: 0, x: 10, y: 20 },
  b: { frame: 1, x: 12, y: 19 },
  c: { frame: 2, x: 14, y: 18 },
  d: { frame: 3, x: 16, y: 17 },
  x: { frame: 3, x: 17, y: 17 },
}

// Deterministic pilot fields. The two constant-velocity tracks have
// different initial positions and velocities, plus a distractor per frame.
export const catalog: Record<string, Field> = { 'toy-01': toy }
for (const field of [1, 2, 3]) {
  const detections: Field = {}
  for (const frame of [0, 1, 2, 3]) {
    detections[`p${frame}`] = { frame, x: field + 2 * frame, y: 8 + field * frame }
    detections[`q${frame}`] = { frame, x: 15 - field * frame, y: 20 - 2 * frame }
    detections[`z${frame}`] = { frame, x: 8 + frame * frame, y: 10 + field + frame }
  }
  catalog[`field-0${field}`] = detections
}
export const dataset = digest(JSON.stringify(catalog))
