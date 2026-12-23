import { test } from '@japa/runner'
import positionTest from '#missions/beyond-neptune/position_test'
import { checks, claims, listed } from '#missions/beyond-neptune/plain_language'
import { questions, standards } from '#missions/beyond-neptune/standards'
import type { Evidence, Finding } from '#types/beyond_neptune'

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

function compare(
  from: { ra: number; dec: number },
  to: { ra: number; dec: number },
  { kind = 'prediction', changed = {} }: { kind?: string; changed?: object } = {}
) {
  return positionTest(
    {
      observation: { measurements: [{ ...predicted, sigmaArcsec: 2, ...from }] },
    } as unknown as Evidence,
    {
      inputs: [{ id: 'held', exposure: 'visit-2', observatory: 'A' }],
      observation: { measurements: [{ ...detected, ...to, ...changed }] },
    } as unknown as Evidence,
    { independent: { kind, inputs: ['held'] } } as Finding['finding']
  )
}

test.group('A predicted position', () => {
  test('measures the miss to the {side} on the sky')
    .with([
      { side: 'north', to: { ra: 40, dec: 60.001 }, separation: 3.6, bearing: 0 },
      { side: 'east', to: { ra: 40.002, dec: 60 }, separation: 3.6, bearing: 90 },
      { side: 'west', to: { ra: 39.998, dec: 60 }, separation: 3.6, bearing: -90 },
    ])
    .run(({ assert }, { to, separation, bearing }) => {
      const result = compare({ ra: 40, dec: 60 }, to)
      assert.closeTo(result!.separation, separation, 0.001)
      assert.closeTo(result!.bearing, bearing, 0.01)
      assert.equal(result!.radius, 4)
      assert.equal(result!.sigma, 0.2)
    })

  test('stays small across zero right ascension', ({ assert }) => {
    const result = compare({ ra: 359.9999, dec: 0 }, { ra: 0.0001, dec: 0 })
    assert.closeTo(result!.separation, 0.72, 0.001)
    assert.closeTo(result!.bearing, 90, 0.01)
  })

  test('is not drawn for {reason}')
    .with([
      { reason: 'another kind of test', options: { kind: 'analysis' } },
      { reason: 'another exposure', options: { changed: { exposure: 'visit-3' } } },
      { reason: 'another time', options: { changed: { utcMidpoint: '2021-01-02T00:00:00Z' } } },
      { reason: 'another filter', options: { changed: { band: 'g' } } },
      { reason: 'another frame', options: { changed: { frame: 'J2000' } } },
      { reason: 'an input outside the test', options: { changed: { inputs: ['fit'] } } },
      { reason: 'an upper limit', options: { changed: { kind: 'upper-limit' } } },
    ])
    .run(({ assert }, { options }) => {
      assert.isNull(compare({ ra: 40, dec: 60 }, { ra: 40, dec: 60 }, options))
    })
})

test.group('Plain language', () => {
  test('every check and claim has its own short words', ({ assert }) => {
    assert.sameMembers(Object.keys(checks), Object.keys(questions))
    assert.sameMembers(Object.keys(claims), Object.keys(standards))
    for (const [item, { question, topic, meaning }] of Object.entries(checks)) {
      assert.match(question, /^[A-Z].{8,48}\?$/, item)
      assert.isAtMost(meaning.length, 160, item)
      assert.match(meaning, /[.?]$/, item)
      assert.notMatch(topic, /^[A-Z]|[.?]$/, item)
      // No dashes, checklist codes or terms that need a definition of their own.
      assert.notMatch(
        question + topic + meaning,
        /[–—]|\b[MPSH]\d|astrometr|photometr|residual|covariance|albedo|perihel|ephemer/i,
        item
      )
    }
  })

  test('joins several topics into one phrase', ({ assert }) => {
    assert.equal(listed(['its size']), 'its size')
    assert.equal(listed(['its size', 'its spin']), 'its size and its spin')
    assert.equal(listed(['its size', 'its spin', 'its orbit']), 'its size, its spin and its orbit')
  })
})
