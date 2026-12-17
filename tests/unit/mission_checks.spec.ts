import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import RecordFile from '../../app/git/record_file.js'
import TrackletsService from '#missions/tracklets/tracklets_service'
import MosaicService from '#missions/mosaic/mosaic_service'
import { record } from '#tests/helpers/pilot'

test.group('Untrusted files and pinned checkers', () => {
  test('a record rejects {reason}')
    .with([
      { reason: 'duplicate Unicode keys', raw: '{"v":1,"\\u0076":2}' },
      { reason: 'duplicate nested keys', raw: '{"nested":{"a":1,"a":2}}' },
      { reason: 'prototype fields', raw: '{"__proto__":{}}' },
      { reason: 'NUL', raw: '{"summary":"\\u0000"}' },
      { reason: 'invalid Unicode', raw: '{"summary":"\\ud800"}' },
      { reason: 'infinite numbers', raw: '{"score":1e999}' },
      { reason: 'escaped secrets', raw: '{"pass\\u0077ord":"abc123xyz"}' },
      { reason: 'trailing tokens', raw: '{} trailing' },
      { reason: 'comments', raw: '/* comment */ {}' },
      { reason: 'excessive depth', raw: '{"tags":' + '['.repeat(10) + '0' + ']'.repeat(10) + '}' },
      { reason: 'excessive bytes', raw: '{"x":"' + '🛰'.repeat(5000) + '"}' },
    ])
    .run(({ assert }, { raw }) => assert.throws(() => new RecordFile(raw).parse()))

  test('on {scope} the checker measures {measured} for {ids} despite a fabricated score')
    .with([
      { scope: 'toy-01', ids: ['a', 'b', 'c', 'x'], measured: 1 },
      { scope: 'toy-01', ids: ['a', 'b', 'c', 'd'], measured: 0 },
      { scope: 'field-01', ids: ['q0', 'q1', 'z2', 'q3'], measured: 6 },
    ])
    .run(async ({ assert }, { scope, ids, measured }) => {
      const mission = await app.container.make(TrackletsService)
      const proposal = { ...record, scope, score: 999999 }
      const input = await mission.validate(proposal, { 'track.json': { ids } })
      const result = mission.verify({ record: proposal, input, digests: {} })
      assert.equal(result.outcome, measured ? 'failed' : 'passed')
      assert.equal(result.measured, measured)
      assert.lengthOf(result.checker, 64)
    })

  test('an out-of-order detection is rejected', async ({ assert }) => {
    const mission = await app.container.make(TrackletsService)
    await assert.rejects(() =>
      mission.validate(record, { 'track.json': { ids: ['b', 'a', 'c', 'd'] } })
    )
  })

  test('field {scope} distinguishes track {prefix} from distractors')
    .with(
      ['field-01', 'field-02', 'field-03'].flatMap((scope) =>
        ['p', 'q', 'z'].map((prefix) => ({ scope, prefix }))
      )
    )
    .run(async ({ assert }, { scope, prefix }) => {
      const mission = await app.container.make(TrackletsService)
      const ids = [0, 1, 2, 3].map((i) => prefix + i)
      const input = await mission.validate({ ...record, scope }, { 'track.json': { ids } })
      const result = mission.verify({ record: { ...record, scope }, input, digests: {} })
      assert.equal(result.outcome, prefix === 'z' ? 'failed' : 'passed')
    })

  test('Mosaic checks {matched} matching rows and columns')
    .with([
      { rows: ['00100', '01110', '11111', '01110', '00100'], matched: 10 },
      { rows: ['10000', '11100', '11111', '01110', '00100'], matched: 7 },
    ])
    .run(async ({ assert }, { rows, matched }) => {
      const mission = await app.container.make(MosaicService)
      const proposal = { ...record, scope: 'diamond' }
      const input = await mission.validate(proposal, { 'grid.json': { rows } })
      const verdict = mission.verify({ record: proposal, input, digests: {} })
      assert.equal(verdict.measured, matched)
      assert.equal(verdict.outcome, matched === 10 ? 'passed' : 'failed')
    })
})
