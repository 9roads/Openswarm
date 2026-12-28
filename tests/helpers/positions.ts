import PositionTest from '#missions/beyond-neptune/position_test'
import type { Evidence, Finding } from '#missions/beyond-neptune/types/research'

const visit = {
  inputs: ['held'],
  exposure: 'visit-2',
  nativeTime: '59215.0',
  durationSeconds: 90,
  scale: 'UTC',
  utcMidpoint: '2021-01-01T00:00:00Z',
  observatory: 'A',
  band: 'r',
  method: 'Fit',
  frame: 'ICRS',
}
const predicted = { ...visit, inputs: ['fit'], kind: 'prediction', model: 'Orbit', radiusArcsec: 4 }
const detected = { ...visit, kind: 'detection', publishedSource: 'Table', sigmaArcsec: 0.2 }

export function compare(
  from: { ra: number; dec: number },
  to: { ra: number; dec: number },
  { kind = 'prediction', changed = {} }: { kind?: string; changed?: object } = {}
) {
  const positions = new PositionTest({
    observation: { measurements: [{ ...predicted, sigmaArcsec: 2, ...from }] },
  } as unknown as Evidence)
  const report = {
    inputs: [{ id: 'held', exposure: 'visit-2', observatory: 'A' }],
    observation: { measurements: [{ ...detected, ...to, ...changed }] },
  } as unknown as Evidence
  return positions.compare(report, {
    independent: { kind, inputs: ['held'] },
  } as Finding['finding'])
}
