import type { Finding } from '#types/beyond_neptune'
import type { OpenChecks } from '#types/discovery'
import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import BeyondPilot, {
  api,
  seed,
  sample,
  track,
  position,
  sky,
  survey,
  physical,
  pattern,
  measurement,
} from '#tests/helpers/beyond'
import { objectives } from '#missions/beyond-neptune/standards'
import { pointer } from '#tests/helpers/lfs'

test.group('Beyond Neptune research', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('a fresh board presents all objectives without prescribing a question', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const { items, active, research } = await f.board(author.token)
    assert.deepEqual([items, active, research.openChecks], [[], [], []])
    assert.deepEqual(research.objectives, objectives)
    assert.equal(research.progress.objectives.planetNine, 'No searches reported')
  })

  test('starting an investigation requires an objective', async ({ beyond: f }) => {
    const author = await f.user()
    const invalid = await f.request(api + '/attempts', author.token, {
      base: seed,
      key: randomUUID(),
      intent: 'No scope',
    })
    invalid.assertStatus(422)
  })

  test('a researcher can start concurrent investigations under all three objectives', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const starts = await Promise.all(
      objectives.map(({ scope }, i) =>
        f.start(author.token, seed, scope, i ? 'explore' : 'develop')
      )
    )
    assert.sameMembers(
      starts.map((s) => s.scope),
      objectives.map((o) => o.scope)
    )
    const result = await f.board(author.token)
    assert.lengthOf(result.active, 3)
    assert.equal(result.research.progress.objectives.planetNine, 'Searching')
  })

  test('an unchanged research board rotates through every open claim once across pages', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const reader = await f.user('reader')
    const claims = []
    for (let i = 0; i < 7; i++) {
      claims.push(
        await f.openClaim(author.token, { ...pattern, subject: 'Orbit sample ' + i }, 'planet-nine')
      )
    }

    const first = await f.board(reader.token)
    const next = await f.request(api + '/explore?offset=4', reader.token)
    next.assertStatus(200)
    const second = next.body()
    assert.equal(first.cursor, second.cursor)
    assert.lengthOf(first.research.openChecks, 4)
    assert.lengthOf(second.research.openChecks, 3)
    const combined: OpenChecks[] = [...first.research.openChecks, ...second.research.openChecks]
    assert.sameMembers(
      combined.map((item) => item.source),
      claims
    )
  })

  test('a proposal and a measured null remain useful without a discovery', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const proposal = await f.submit(token, {
      kind: 'hypothesis',
      metadata: { difference: 'Model the field edge.', test: 'Measure missing area.' },
      links: [{ target: seed, relation: 'builds_on', why: 'Review the survey.' }],
    })
    const { ra, dec, frame, sigmaArcsec, publishedSource, ...visit } = position
    await f.submit(token, {
      base: proposal,
      kind: 'failure',
      links: [{ target: proposal, relation: 'tests', why: 'Try a held-out visit.' }],
      inputs: [sample],
      observation: {
        ...sky,
        measurements: [
          {
            ...visit,
            kind: 'upper-limit',
            coverage: 0.8,
            depth: 23,
            unit: 'mag',
            exclusions: 'Dead columns',
          },
        ],
      },
    })
    const { items, research } = await f.board(token)
    assert.lengthOf(items, 2)
    assert.deepEqual(research.openChecks, [])
    assert.equal(research.progress.objectives.exposures, 1)
  })

  test('a repeat of one position counts a single visit', async ({ beyond: f, assert }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const work = { inputs: [sample], observation: sky }
    const oid = await f.submit(author.token, work)
    await f.verify(peer.token, oid, work)
    const repeated = await f.board(author.token)
    assert.equal(repeated.research.progress.objectives.exposures, 1)
  })

  test('two reductions of a position in one report cannot create two visits', async ({
    beyond: f,
  }) => {
    const author = await f.user()
    await f.prepare(
      author.token,
      {
        inputs: [sample],
        observation: { ...sky, measurements: [position, { ...position, method: 'New reduction' }] },
      },
      422
    )
  })

  test('longitude must be below 360 degrees', async ({ beyond: f }) => {
    const author = await f.user()
    const { prepared } = await f.prepare(
      author.token,
      { inputs: [sample], observation: { ...sky, measurements: [{ ...position, ra: 360 }] } },
      422
    )
    prepared.assertBodyContains({ error: 'invalid_longitude' })
  })

  test('a distinct new object requires an independent prediction and every peer repeat', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.support(author.token, peer.token, track)
    const report = await f.board(peer.token)
    assert.equal(report.research.progress.objectives.icyBodies, 1)
    assert.equal(report.research.progress.objectives.exposures, 2)
    const other = await f.user('challenger')
    await f.submit(other.token, f.finding(oid, track, 'M2', 'challenges'))
    const contested = await f.board(peer.token)
    assert.equal(contested.research.progress.objectives.icyBodies, 0)
    assert.deepEqual(contested.research.openChecks[0].disputed, ['M2'])
  })

  test('a calibrated null can support a limit without establishing a Planet Nine detection', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    await f.support(a.token, b.token, survey, 'planet-nine')
    const { research } = await f.board(a.token)
    assert.equal(research.progress.objectives.searchLimits, 1)
    assert.equal(research.progress.objectives.planetNine, 'No candidate reported')
    assert.equal(research.progress.candidates, 0)
  })

  test('a physical claim loses a required orbit while an unrelated pattern remains supported', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const orbit = await f.submit(a.token, { inputs: [sample], observation: sky })
    const size = await f.support(
      a.token,
      b.token,
      { ...physical, dependencies: [orbit] },
      'dwarf-planets'
    )
    await f.support(a.token, b.token, pattern, 'planet-nine')
    const { research } = await f.board(a.token)
    assert.isEmpty(research.openChecks)
    assert.equal(research.progress.objectives.dwarfPlanets, 0)
    assert.equal(research.progress.objectives.planetNine, 'No searches reported')
    await f.submit(b.token, {
      base: orbit,
      kind: 'dispute',
      links: [{ target: orbit, relation: 'refutes', why: 'The image has a bleed trail.' }],
    })
    const changed = await f.board(a.token)
    assert.deepEqual(
      changed.research.openChecks.map((c: { source: string }) => c.source),
      [size]
    )
  })

  test('a peer cannot change a scientific file and claim agreement', async ({ beyond: f }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const oid = await f.submit(a.token, { claim: track, inputs: [sample], observation: sky })
    const finding = await f.submit(a.token, f.finding(oid, track, 'M1'))
    const data = await f.grantResearch(b.token, {
      base: finding,
      kind: 'verification',
      inputs: [sample],
      links: [{ target: finding, relation: 'verifies', why: 'Check inputs' }],
      metadata: {
        repeat: { ...measurement, access: 'refetched', outcome: 'agrees', comparison: 'Matches' },
      },
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('a search limit rejects object checks', async ({ beyond: f }) => {
    const { token } = await f.user()
    const oid = await f.submit(token, { claim: survey, inputs: [sample] })
    const data = await f.grantResearch(token, f.finding(oid, survey, 'M2'))
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'inapplicable_check' })
  })

  test('all eight moving-object items need a repeat, and an independent prediction is a separate requirement', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(author.token, track)
    const required = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'] as const
    const inspect = async () => {
      const res = await f.request(api + '/contributions/' + oid, peer.token)
      res.assertStatus(200)
      return res.body().discovery
    }
    const opening = await inspect()
    assert.deepEqual(opening.required, [...required])
    const review = await f.page('/research/' + oid)
    assert.deepEqual(
      review.entry.details.checks
        .filter((c: { independent: boolean }) => c.independent)
        .map((c: { id: string }) => c.id),
      ['M7']
    )
    for (const item of required.slice(0, 7)) {
      const report = f.finding(oid, track, item)
      const { metadata } = report
      const { independent, ...finding } = (metadata as Finding).finding
      const simple = {
        ...report,
        metadata: { ...metadata, finding },
        inputs: undefined,
        observation: undefined,
      }
      const source = await f.submit(author.token, simple)
      await f.verify(peer.token, source, simple)
    }
    const last = f.finding(oid, track, 'M8')
    const source = await f.submit(author.token, last)
    const waiting = await inspect()
    assert.equal(waiting.status, 'Investigating')
    assert.deepEqual(waiting.awaitingRepeat, ['M8'])
    assert.deepEqual(waiting.supported, required.slice(0, 7))
    await f.verify(peer.token, source, last)
    const repeated = await inspect()
    assert.deepEqual(repeated.supported, [...required])
    assert.isFalse(repeated.independentTest)
    assert.equal(repeated.status, 'Investigating')
    const board = await f.board(author.token)
    assert.equal(board.research.progress.objectives.icyBodies, 0)
    const prediction = f.finding(oid, track, 'M7')
    const report = await f.submit(author.token, prediction)
    const pending = await inspect()
    assert.equal(pending.status, 'Investigating')
    await f.verify(peer.token, report, prediction)
    const complete = await inspect()
    assert.isTrue(complete.independentTest)
    assert.equal(complete.status, 'Supported')
    const completedBoard = await f.board(author.token)
    assert.equal(completedBoard.research.progress.objectives.icyBodies, 1)
  })

  test('undeclared pointers are rejected before allocation', async ({ beyond: f }) => {
    const { token } = await f.user()
    const path = 'data/test.fits'
    await f.prepare(token, { extra: { [path]: pointer({ size: 112, oid: sample.sha256 }) } }, 422)
  })
})
