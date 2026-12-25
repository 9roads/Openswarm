import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import PlanetChecks from '#missions/beyond-neptune/migrations/1797962348911_extend_planet_nine_checks'
import BeyondPilot, {
  api,
  mission,
  seed,
  sample,
  other,
  track,
  physical,
  survey,
  pattern,
  position,
  timing,
  sky,
  consistent,
  dissent,
  dwarf,
  distant,
} from '#tests/helpers/beyond'
import type { Claim, Finding } from '#types/beyond_neptune'
import TestEditor, { headline } from '#tests/helpers/editor'

test.group('Beyond Neptune evidence and scientific status', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    const cleanup = await context.beyond.setup()
    return async () => {
      cleanup()
      // A focused run can end on extended checks that prevent migration rollback.
      await db.from('beyond_reports').where('mission', mission).delete()
    }
  })

  // These expectations come from the review guide. Never derive them from
  // standards.ts, the same source used by admission and the public checklist.
  test('a {conclusion} opens with its own evidence requirements')
    .with([
      {
        conclusion: 'position',
        base: track,
        items: 'M1 M2 M3',
        at: 'M3',
        independent: 'reduction',
      },
      {
        conclusion: 'recovery',
        base: track,
        items: 'M1 M2 M3 M4 M5 M6 M7',
        at: 'M7',
        independent: 'visit',
      },
      {
        conclusion: 'new-tno',
        base: track,
        items: 'M1 M2 M3 M4 M5 M6 M7 M8',
        at: 'M7',
        independent: 'prediction',
      },
      {
        conclusion: 'distant-mover',
        base: distant,
        items: 'M1 M2 M3 M4 M5 M6 M7 M8',
        at: 'M7',
        independent: 'prediction',
      },
      {
        conclusion: 'planet-nine-candidate',
        base: distant,
        items: 'M1 M2 M3 M4 M5 M6 M7 M8 M9 M10 M11',
        at: 'M7',
        independent: 'prediction',
      },
      {
        conclusion: 'brightness',
        base: physical,
        items: 'P1 P2',
        at: 'P2',
        independent: 'reduction',
      },
      {
        conclusion: 'size-scenario',
        base: physical,
        items: 'P1 P2 P3',
        at: 'P3',
        independent: 'analysis',
      },
      { conclusion: 'diameter', base: physical, items: 'P1 P4', at: 'P4', independent: 'analysis' },
      {
        conclusion: 'thermal-diameter',
        base: physical,
        items: 'P1 P2 P4',
        at: 'P4',
        independent: 'analysis',
      },
      { conclusion: 'spin', base: physical, items: 'P1 P5', at: 'P5', independent: 'analysis' },
      {
        conclusion: 'mass',
        base: {
          ...physical,
          parameters: {
            ...physical.parameters,
            property: 'mass',
            unit: 'kg',
            massEvidence: 'mutual-orbit',
          },
        },
        items: 'P1 P6',
        at: 'P6',
        independent: 'analysis',
      },
      {
        conclusion: 'surface-ice',
        base: physical,
        items: 'P1 P7',
        at: 'P7',
        independent: 'reduction',
      },
      {
        conclusion: 'dwarf-candidate',
        base: dwarf,
        items: 'P1 P2 P4 P5 P6 P8',
        at: 'P8',
        independent: 'analysis',
      },
      {
        conclusion: 'sensitivity',
        base: survey,
        items: 'S1 S2 S3 S4 S5 S6',
        at: 'S4',
        independent: 'held out',
      },
      {
        conclusion: 'coverage',
        base: survey,
        items: 'S1 S2 S3 S4 S5 S6 S7',
        at: 'S4',
        independent: 'held out',
      },
      {
        conclusion: 'exclusion',
        base: survey,
        items: 'S1 S2 S3 S4 S5 S6 S7',
        at: 'S4',
        independent: 'held out',
      },
      { conclusion: 'pattern', base: pattern, items: 'H1 H2', at: 'H2', independent: 'analysis' },
      {
        conclusion: 'population',
        base: pattern,
        items: 'H1 H2 H3 H4 H5 H6',
        at: 'H5',
        independent: 'simulator',
      },
      {
        conclusion: 'prediction',
        base: pattern,
        items: 'H1 H2 H3 H4 H5 H6 H7',
        at: 'H7',
        independent: 'held out',
      },
    ])
    .run(async ({ beyond: f, assert }, { conclusion, base, items, at, independent }) => {
      const { token } = await f.user()
      const claim = { ...base, conclusion } as Claim
      const scope =
        base === track
          ? 'icy-bodies'
          : base.type === 'physical-characterization'
            ? 'dwarf-planets'
            : 'planet-nine'
      if (claim.type === 'orbital-hypothesis') {
        claim.parameters = { ...claim.parameters, selection: 'Measured sky footprint' }
        if (claim.conclusion === 'prediction') {
          const prediction = await f.submit(token, {
            scope,
            kind: 'hypothesis',
            metadata: {
              difference: 'Predict a different region.',
              test: 'Check the held-out region.',
            },
            links: [{ target: seed, relation: 'builds_on', why: 'Test a prediction.' }],
          })
          claim.parameters.prediction = prediction
          claim.dependencies = [prediction]
        }
      }
      const oid = await f.openClaim(token, claim, scope)
      const res = await f.request(api + '/contributions/' + oid, token)
      res.assertStatus(200)
      const review = res.body().discovery
      assert.equal(review.conclusion, conclusion)
      assert.equal(review.status, 'Investigating')
      assert.deepEqual(review.required, items.split(' '))
      assert.isEmpty(review.supported)
      assert.isFalse(review.independentTest)
      const { entry } = await f.page('/research/' + oid)
      assert.equal(entry.details.independent, independent)
      assert.deepEqual(
        entry.details.checks
          .filter((c: { independent: boolean }) => c.independent)
          .map((c: { id: string }) => c.id),
        [at]
      )
    })

  test('a second supported claim for a known alias does not double the object count', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const original = await f.support(author.token, peer.token, track)
    const alias: Claim = {
      ...track,
      subject: 'Alternate name',
      dependencies: [original],
      parameters: { ...track.parameters, association: 'alias', sameAs: original },
    }
    const second = await f.support(author.token, peer.token, alias)
    const detail = await f.page('/research/' + second)
    assert.equal(detail.entry.details.status, 'Supported')
    const page = await f.page()
    assert.equal(page.goals[0].found, 1)
  })

  test('a later identification keeps the recovery and retires the candidate and story', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const recovery = await f.user('recovery')
    const reviewer = await f.user('reviewer')
    const original = await f.support(author.token, peer.token, track)
    const editor = new TestEditor(f)
    const cleanup = editor.setup()
    try {
      await editor.run()
    } finally {
      cleanup()
    }
    const first = await f.page()
    assert.equal(first.editions[0]?.headline, headline)
    assert.equal(first.goals[0].found, 1)
    const match: Claim = {
      ...track,
      subject: 'Published designation',
      conclusion: 'recovery',
      parameters: { ...track.parameters, match: 'known' },
    }
    const found = await f.support(recovery.token, reviewer.token, match)
    const after = await f.page()
    assert.equal(after.goals[0].found, 0)
    assert.notEqual(after.editions[0]?.headline, headline)
    assert.include(after.overview, '2 telescope images')
    const history = await f.page('/updates')
    assert.isEmpty(history.editions)
    const detail = await f.page('/research/' + original)
    assert.equal(detail.entry.details.status, 'Disputed')
    assert.include(detail.entry.details.reason, 'known')
    const known = await f.page('/research/' + found)
    assert.equal(known.entry.details.status, 'Supported')
  })

  test('a dossier for an unresolved component stays under investigation', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const otherBody = {
      ...dwarf,
      parameters: { ...dwarf.parameters, body: 'two', component: 'unresolved' as const },
    }
    const uncertain = await f.support(a.token, b.token, otherBody, 'dwarf-planets')
    const unresolved = await f.page('/research/' + uncertain)
    assert.equal(unresolved.entry.details.status, 'Investigating')
    const before = await f.page()
    assert.equal(before.goals[1].found, 0)
  })

  test('a supported primary with uncertain equilibrium counts as a dwarf candidate', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    await f.support(a.token, b.token, dwarf, 'dwarf-planets')
    const after = await f.page()
    assert.equal(after.goals[1].found, 1)
    assert.equal(after.goals[0].found, 0)
  })

  test('an orbit diagram must contain one longitude per member of the sample', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const angles = [11, 46, 325]
    const parameters = { ...pattern.parameters, perihelia: angles }
    await f.prepare(token, f.opening({ ...pattern, parameters }), 422)
    const oid = await f.openClaim(token, { ...pattern, parameters: { ...parameters, size: 3 } })
    const page = await f.page('/research/' + oid)
    assert.deepEqual(page.entry.details.graphic.perihelia, angles)
  })

  test('the submission rejects {problem} in a chart')
    .with([
      { problem: 'a zero night count', parameters: { nights: 0 } },
      {
        problem: 'a parabolic orbit',
        parameters: {
          elements: {
            epoch: '2025-01-01',
            axisAU: 44,
            node: 90,
            inclination: 1,
            argument: 45,
            eccentricity: 1,
          },
        },
      },
      { problem: 'a partial orbit', parameters: { elements: { axisAU: 40 } } },
      { problem: 'an invalid direction', parameters: { size: 1, perihelia: [400] } },
      {
        problem: 'a 129-point sample',
        parameters: { size: 129, perihelia: Array.from({ length: 129 }, (_, i) => i) },
      },
      {
        problem: '129 field centers',
        parameters: { fieldCenters: Array.from({ length: 129 }, (_, ra) => ({ ra, dec: 3 })) },
      },
    ])
    .run(async ({ beyond: f }, { parameters }) => {
      const { token } = await f.user()
      const base =
        'fieldCenters' in parameters ? survey : 'perihelia' in parameters ? pattern : track
      const claim = { ...base, parameters: { ...base.parameters, ...parameters } } as Claim
      await f.prepare(token, f.opening(claim), 422)
    })

  test('an out-of-range sky direction cannot reach the chart', async ({ beyond: f }) => {
    const { token } = await f.user()
    await f.prepare(
      token,
      f.opening({
        ...survey,
        parameters: { ...survey.parameters, fieldCenters: [{ ra: 41, dec: 91 }] },
      }),
      422
    )
  })

  test('a fitted heliocentric period cannot establish a mass', async ({ beyond: f }) => {
    const a = await f.user()
    const { prepared } = await f.prepare(
      a.token,
      {
        claim: {
          ...physical,
          conclusion: 'mass',
          parameters: {
            ...physical.parameters,
            property: 'mass',
            method: 'Fitted heliocentric period',
          },
        },
        inputs: [sample],
      },
      422
    )
    prepared.assertBodyContains({ error: 'incomplete_physical_evidence' })
  })

  test('repeats cannot overcome {reason} in a dwarf candidate dossier')
    .with([
      {
        reason: 'missing positive evidence',
        candidacy: undefined,
        solarOrbit: 'consistent',
        notSatellite: 'consistent',
      },
      {
        reason: 'uncertain solar orbit',
        candidacy: 'Proposed',
        solarOrbit: 'uncertain',
        notSatellite: 'consistent',
      },
      {
        reason: 'a known satellite',
        candidacy: 'Proposed',
        solarOrbit: 'consistent',
        notSatellite: 'excluded',
      },
    ] as const)
    .run(async ({ beyond: f, assert }, { candidacy, solarOrbit, notSatellite }) => {
      const author = await f.user()
      const peer = await f.user('peer')
      const criteria = {
        ...dwarf.parameters.criteria!,
        solarOrbit: { ...consistent, outcome: solarOrbit },
        notSatellite: { ...consistent, outcome: notSatellite },
      }
      const oid = await f.support(
        author.token,
        peer.token,
        { ...dwarf, parameters: { ...dwarf.parameters, candidacy, criteria } },
        'dwarf-planets'
      )
      const page = await f.page('/research/' + oid)
      assert.equal(page.entry.details.status, 'Investigating')
      const home = await f.page()
      assert.equal(home.goals[1].found, 0)
    })

  test('a repeated exclusion cannot count when {reason}')
    .with([
      { reason: 'no fields are usable', usable: 0 },
      { reason: 'the search is insensitive', usable: 90 },
    ])
    .run(async ({ beyond: f, assert }, { usable }) => {
      const author = await f.user()
      const peer = await f.user('peer')
      const oid = await f.support(
        author.token,
        peer.token,
        {
          ...survey,
          parameters: {
            ...survey.parameters,
            usable,
            recovered: 0,
            efficiency: 0,
          },
        },
        'planet-nine'
      )
      const detail = await f.page('/research/' + oid)
      assert.equal(detail.entry.details.status, 'Investigating')
      const page = await f.page()
      assert.equal(page.goals[2].found, 0)
      assert.include(page.goals[2].text, 'We are still looking.')
    })

  test('a surviving candidate blocks exclusion even when sensitivity is supported', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const limits = { ...survey, parameters: { ...survey.parameters, survivors: 1 } }
    const oid = await f.support(a.token, b.token, limits, 'planet-nine')
    const stalled = await f.page('/research/' + oid)
    assert.equal(stalled.entry.details.status, 'Investigating')
    await f.support(a.token, b.token, { ...limits, conclusion: 'sensitivity' }, 'planet-nine')
    const page = await f.page()
    assert.equal(page.goals[2].found, 0)
    assert.include(page.overview, 'tested how easily Planet Nine could escape detection')
  })

  test('the original eight checks stay on record while a Planet Nine candidate needs three more', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(author.token, distant, 'planet-nine')
    await db.transaction(async (trx) => {
      await new PlanetChecks(trx, 'planet_checks').execDown()
    })
    for (const item of ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'] as const) {
      const work = { ...f.finding(oid, distant, item), scope: 'planet-nine' }
      await f.verify(peer.token, await f.submit(author.token, work), work)
    }
    const before = await f.page()
    assert.equal(before.goals[2].found, 1)
    await db.transaction(async (trx) => {
      await new PlanetChecks(trx, 'planet_checks').execUp()
    })
    const upgraded = await f.page()
    assert.equal(upgraded.goals[2].found, 0)
    assert.include(upgraded.goals[2].text, 'still checking one lead')
    const { entry } = await f.page('/research/' + oid)
    assert.equal(entry.details.version, 2)
    assert.lengthOf(
      entry.details.checks.filter((c: { status: string }) => c.status === 'Supported'),
      8
    )
    assert.lengthOf(entry.details.checks, 11)
    assert.isNull(entry.details.massStudy)
    for (const item of ['M9', 'M10', 'M11'] as const) {
      const work = { ...f.finding(oid, distant, item), scope: 'planet-nine' }
      await f.verify(peer.token, await f.submit(author.token, work), work)
    }
    const complete = await f.page()
    assert.equal(complete.goals[2].found, 1)
    assert.notInclude(complete.goals[2].text, 'investigation')
  }).timeout(30000)

  test('a mass study must cite the exact candidate and remains a separate assessment', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.support(author.token, peer.token, distant, 'planet-nine')
    const mass = {
      ...physical,
      conclusion: 'mass' as const,
      parameters: {
        ...physical.parameters,
        property: 'mass',
        unit: 'kg',
        value: 1e22,
        massEvidence: 'mutual-orbit' as const,
      },
    }
    await f.openClaim(author.token, mass, 'planet-nine')
    const details = async () => {
      const { entry } = await f.page('/research/' + oid)
      return entry.details
    }
    const initial = await details()
    assert.isNull(initial.massStudy)
    const linked = { ...mass, dependencies: [oid] }
    const study = await f.openClaim(author.token, linked, 'planet-nine')
    const awaiting = await details()
    assert.deepEqual(awaiting.massStudy, { oid: study, status: 'Investigating' })
    await f.support(author.token, peer.token, linked, 'planet-nine', study)
    const verified = await details()
    assert.deepEqual(verified.massStudy, { oid: study, status: 'Supported' })
    assert.lengthOf(verified.checks, 11)
    const mod = await f.user('moderator', true)
    await f.moderate(mod.token, 'restrict', { oid: study })
    const restricted = await details()
    assert.isNull(restricted.massStudy)
  }).timeout(30000)

  test('direct searches, orbital patterns and supported orbital compatibility are distinct', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    await f.support(a.token, b.token, pattern, 'planet-nine')
    const indirect = await f.page()
    assert.equal(indirect.goals[2].found, 0)
    assert.include(indirect.overview, 'tested the orbits of distant objects')
    await f.submit(a.token, {
      scope: 'planet-nine',
      claim: distant,
      inputs: [sample],
      observation: sky,
    })
    const open = await f.page()
    assert.equal(open.goals[2].found, 0)
    assert.include(open.goals[2].text, 'still checking one lead')
    await f.support(a.token, b.token, distant, 'planet-nine')
    const compatible = await f.page()
    assert.equal(compatible.goals[2].found, 1)
    assert.equal(compatible.goals[0].found, 0)
  })

  test('two supported Planet Nine fits for one body count once and remain available', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    await f.support(author.token, peer.token, distant, 'planet-nine')
    const observer = await f.user('observer')
    const reviewer = await f.user('reviewer')
    const second = { ...distant, subject: 'Second fit' }
    await f.support(observer.token, reviewer.token, second, 'planet-nine')
    const home = await f.page()
    assert.equal(home.goals[2].found, 1)
    const sightings = await f.page('/discoveries?objective=planet-nine')
    assert.lengthOf(sightings.rows, 2)
  }).timeout(30000)

  test('a suspended input blocks the fit for {reason}')
    .with([
      { reason: 'a reused exposure', product: other },
      {
        reason: 'a fresh exposure',
        product: { ...other, exposure: 'fresh', product: 'separate', sha256: '1'.repeat(64) },
      },
    ])
    .run(async ({ beyond: f }, { product }) => {
      const source = await f.user('source')
      const author = await f.user()
      const peer = await f.user('peer')
      const moderator = await f.user('moderator', true)
      const exposure = await f.submit(source.token, { inputs: [other] })
      const claim = { ...survey, dependencies: [exposure] }
      const opening = await f.submit(author.token, {
        claim,
        inputs: [sample],
        links: [{ target: exposure, relation: 'uses_data', why: 'Part of the fitted sample.' }],
      })
      await f.moderate(moderator.token, 'suspend', { handle: 'source' })
      const report = { ...f.finding(opening, claim, 'S4'), inputs: [product] }
      const result = await f.admit(await f.grantResearch(peer.token, report))
      result.assertStatus(422)
      result.assertBodyContains({ error: 'unavailable_fit' })
      await f.moderate(moderator.token, 'reinstate', { handle: 'source' })
      const overlap = await f.admit(
        await f.grantResearch(peer.token, f.finding(opening, claim, 'S4'))
      )
      overlap.assertStatus(422)
      overlap.assertBodyContains({ error: 'overlapping_inputs' })
    })

  test('a preregistered position {condition}')
    .with([
      { condition: 'accepts longitude wraparound and equivalent midpoint precision' },
      {
        condition: 'rejects a detection in another region',
        ra: position.ra,
        error: 'missing_independent_visit',
      },
      {
        condition: 'rejects even a one-nanosecond shift',
        utcMidpoint: '2021-01-01T00:00:00.000000001Z',
        error: 'missing_independent_visit',
      },
      {
        condition: 'rejects a stack containing pixels from the fit',
        constituents: [sample.exposure!],
        error: 'overlapping_inputs',
      },
    ])
    .run(async ({ beyond: f }, { ra, utcMidpoint, constituents, error }) => {
      const a = await f.user()
      const prediction = {
        ...timing,
        kind: 'prediction' as const,
        model: 'Frozen fit',
        frame: 'ICRS' as const,
        radiusArcsec: 2,
        ra: 359.9999,
        dec: 14,
        sigmaArcsec: 0.3,
        exposure: other.exposure!,
        inputs: [sample.id],
        utcMidpoint: '2021-01-01T00:00:00Z',
      }
      const oid = await f.submit(a.token, {
        claim: track,
        inputs: [sample],
        observation: { ...sky, measurements: [position, prediction] },
      })
      const work = f.finding(oid, track, 'M7')
      const detection = {
        ...position,
        exposure: other.exposure!,
        inputs: [other.id],
        utcMidpoint: utcMidpoint ?? '2021-01-01T00:00:00.000Z',
        ra: ra ?? 0.0001,
      }
      const report = {
        ...work,
        inputs: [{ ...other, constituents }],
        observation: { ...sky, measurements: [detection] },
      }
      if (!error) {
        await f.submit(a.token, report)
        return
      }
      const rejected = await f.admit(await f.grantResearch(a.token, report))
      rejected.assertStatus(422)
      rejected.assertBodyContains({ error })
    })

  test('a midpoint on a nonexistent leap day cannot be submitted', async ({ beyond: f }) => {
    const a = await f.user()
    await f.prepare(
      a.token,
      {
        observation: {
          ...sky,
          measurements: [{ ...position, utcMidpoint: '2021-02-29T00:00:00Z' }],
        },
        inputs: [sample],
      },
      422
    )
  })

  test('an unresolved identity cannot establish novelty and support never passes to another revision', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const oid = await f.support(a.token, b.token, {
      ...track,
      parameters: { ...track.parameters, match: 'unresolved' },
    })
    const incomplete = await f.page()
    assert.equal(incomplete.goals[0].found, 0)
    assert.notProperty(incomplete, 'unresolved')
    const updated = await f.submit(a.token, {
      kind: 'correction',
      base: oid,
      claim: { ...track, revisionOf: oid },
      inputs: [sample],
      observation: sky,
      links: [{ target: oid, relation: 'corrects', why: 'Publish a dated attribution check.' }],
    })
    const page = await f.page('/research/' + updated)
    assert.isEmpty(page.entry.findings)
    assert.equal(page.entry.details.status, 'Investigating')
    const previous = await f.page('/research/' + oid)
    assert.equal(previous.entry.details.status, 'Disputed')
  })

  test('a peer may resolve a specific objection with a repeated finding but cannot hide the history', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const oid = await f.support(a.token, b.token, pattern, 'planet-nine')
    const objector = await f.user('objector')
    const objection = await f.submit(objector.token, {
      ...f.finding(oid, pattern, 'H1', 'challenges'),
      scope: 'planet-nine',
    })
    const correction = f.finding(oid, pattern, 'H1')
    const resolution = {
      ...correction,
      scope: 'planet-nine',
      metadata: { ...(correction.metadata as Finding), resolves: objection },
      links: [
        ...correction.links!,
        {
          target: objection,
          relation: 'builds_on' as const,
          why: 'Check the corrected membership.',
        },
      ],
    }
    const corrected = await f.submit(a.token, resolution)
    const stillOpen = await f.page('/research/' + oid)
    assert.equal(stillOpen.entry.details.status, 'Disputed')
    await f.verify(b.token, corrected, resolution)
    const updated = await f.page('/research/' + oid)
    assert.equal(updated.entry.details.status, 'Supported')
    assert.lengthOf(updated.entry.findings, 4)
  })

  test('only an independently repeated decisive negative can refute the claim', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const oid = await f.submit(a.token, { claim: pattern, inputs: [sample] })
    const work = f.finding(oid, pattern, 'H2', 'rules-out')
    const negative = await f.submit(a.token, work)
    const pending = await f.page('/research/' + oid)
    assert.equal(pending.entry.details.status, 'Disputed')
    const pendingCounts = await f.page()
    assert.equal(pendingCounts.numbers.ruledOut.raw, 0)
    const repeatId = await f.verify(b.token, negative, work)
    const final = await f.page('/research/' + oid)
    assert.equal(final.entry.details.status, 'Refuted')
    assert.isTrue(final.entry.details.documented)
    const decisive = final.entry.details.checks.find((row: { id: string }) => row.id === 'H2')
    assert.include(decisive, { status: 'Refuted', independent: true })
    assert.include(final.entry.findings[0], { oid: negative, review: 'Repeated' })
    const refutedCounts = await f.page()
    assert.equal(refutedCounts.numbers.ruledOut.raw, 1)
    const mod = await f.user('moderator', true)
    await f.moderate(mod.token, 'restrict', { oid: repeatId })
    const hiddenCounts = await f.page()
    assert.equal(hiddenCounts.numbers.ruledOut.raw, 0)
    await f.moderate(mod.token, 'restore', { oid: repeatId })
    const restoredCounts = await f.page()
    assert.equal(restoredCounts.numbers.ruledOut.raw, 1)
  })

  test('a decisive negative can overturn the named supporting test after a repeat', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const c = await f.user('challenger')
    const d = await f.user('reviewer')
    const mod = await f.user('moderator', true)
    const oid = await f.support(a.token, b.token, track)
    const original = await f.check(oid, 'M7')
    const prior = original.outcome!.oid
    const work = f.finding(oid, track, 'M7', 'rules-out')
    work.metadata = { ...work.metadata, resolves: prior }
    work.links!.push({
      relation: 'builds_on',
      target: prior,
      why: 'Check the original prediction.',
    })
    const inside = await f.admit(await f.grantResearch(c.token, work))
    inside.assertStatus(422)
    inside.assertBodyContains({ error: 'contradictory_prediction_result' })
    Object.assign(work.observation!.measurements[0], { ra: 43.01 })
    const negative = await f.submit(c.token, work)
    const read = async () => {
      const page = await f.page('/research/' + oid)
      return page.entry
    }
    const pending = await read()
    assert.equal(pending.details.status, 'Disputed')
    const repeatId = await f.verify(d.token, negative, work)
    const final = await read()
    assert.equal(final.details.status, 'Refuted')
    const decisive = await f.check(oid, 'M7')
    assert.equal(decisive.outcome?.oid, negative)
    assert.isFalse(decisive.outcome?.position?.inside)
    assert.includeMembers(
      final.findings.map((row: { oid: string }) => row.oid),
      [prior, negative]
    )
    const board = await f.board(b.token)
    assert.isEmpty(board.research.openChecks)
    assert.include(board.research.progress.objectives, { icyBodies: 0, ruledOut: 1 })
    await f.moderate(mod.token, 'restrict', { oid: repeatId })
    const reopened = await read()
    assert.equal(reopened.details.status, 'Disputed')
    await f.moderate(mod.token, 'restore', { oid: repeatId })
    const restored = await read()
    assert.equal(restored.details.status, 'Refuted')
  })

  test('a negative resolution cannot target {priorFinding}')
    .with([
      { priorFinding: 'support from the same owner', outcome: 'supports', sameOwner: true },
      { priorFinding: 'another negative finding', outcome: 'rules-out', sameOwner: false },
    ] as const)
    .run(async ({ beyond: f }, { outcome, sameOwner }) => {
      const a = await f.user()
      const { token } = sameOwner ? a : await f.user('peer')
      const oid = await f.openClaim(a.token, pattern)
      const prior = await f.submit(a.token, f.finding(oid, pattern, 'H2', outcome))
      const work = f.finding(oid, pattern, 'H2', 'rules-out')
      work.metadata = { ...work.metadata, resolves: prior }
      work.links!.push({ relation: 'builds_on', target: prior, why: 'Recheck the pattern.' })
      const rejected = await f.admit(await f.grantResearch(token, work))
      rejected.assertStatus(422)
      rejected.assertBodyContains({ error: 'invalid_resolution' })
    })

  test('opposite repeated findings dispute the same item instead of settling the claim', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const challenger = await f.user('challenger')
    const reviewer = await f.user('reviewer')
    const oid = await f.support(author.token, peer.token, pattern, 'planet-nine')
    const before = await f.page('/research/' + oid)
    assert.equal(before.entry.details.status, 'Supported')
    const testWork = {
      ...f.finding(oid, pattern, 'H2', 'rules-out'),
      scope: 'planet-nine',
    }
    const negative = await f.submit(challenger.token, testWork)
    await f.verify(reviewer.token, negative, testWork)

    const inspect = await f.request(api + '/contributions/' + oid, author.token)
    inspect.assertStatus(200)
    const review = inspect.body().discovery
    assert.equal(review.status, 'Disputed')
    assert.deepEqual(review.contested, ['H2'])
    assert.deepEqual(review.supported, ['H1'])
    const board = await f.board(author.token)
    assert.equal(board.research.progress.objectives.orbitTests, 0)
  })

  test('a disagreement on the {target} withdraws the object from the headline')
    .with([{ target: 'claim' }, { target: 'required measurement' }])
    .run(async ({ beyond: f, assert }, { target }) => {
      const { challenge } = await f.claimChallenge(target)
      const moderator = await f.user('moderator', true)
      const count = async () => {
        const { goals } = await f.page()
        return goals[0].found
      }
      assert.equal(await count(), 1)
      const oid = await challenge()
      assert.equal(await count(), 0)
      await f.moderate(moderator.token, 'restrict', { oid })
      assert.equal(await count(), 1)
      await f.moderate(moderator.token, 'restore', { oid })
      assert.equal(await count(), 0)
    })

  test('the contribution distinguishes dissent on the {target} from a disputed dependency')
    .with([
      { target: 'claim', direct: true },
      { target: 'required measurement', direct: false },
    ])
    .run(async ({ beyond: f }, { target, direct }) => {
      const { author, oid, challenge } = await f.claimChallenge(target)
      await challenge()
      const inspected = await f.request(api + '/contributions/' + oid, author.token)
      inspected.assertStatus(200)
      inspected.assertBodyContains({
        discovery: { status: 'Disputed', dissent: direct, blocked: !direct },
      })
    })

  test('a disagreement on the {target} blocks the dependent size estimate')
    .with([{ target: 'claim' }, { target: 'required measurement' }])
    .run(async ({ beyond: f, assert }, { target }) => {
      const { author, peer, oid, challenge } = await f.claimChallenge(target)
      const moderator = await f.user('moderator', true)
      const size = await f.support(
        author.token,
        peer.token,
        { ...physical, dependencies: [oid] },
        'dwarf-planets'
      )
      const status = async () => {
        const { entry } = await f.page('/research/' + size)
        return entry.details.status
      }
      assert.equal(await status(), 'Supported')
      const objection = await challenge()
      const dependent = await f.request(api + '/contributions/' + size, author.token)
      dependent.assertStatus(200)
      assert.include(dependent.body().discovery, { status: 'Disputed', blocked: true })
      await f.moderate(moderator.token, 'restrict', { oid: objection })
      assert.equal(await status(), 'Supported')
      await f.moderate(moderator.token, 'restore', { oid: objection })
      assert.equal(await status(), 'Disputed')
    })

  test('an unresolved challenge never puts a refuted item back on the board', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(token, pattern)
    const ruledOut = f.finding(oid, pattern, 'H2', 'rules-out')
    const testOid = await f.submit(token, ruledOut)
    await f.verify(peer.token, testOid, ruledOut)
    await f.submit(token, f.finding(oid, pattern, 'H1', 'challenges'))
    const report = await f.request(api + '/contributions/' + oid, token)
    report.assertStatus(200)
    report.assertBodyContains({
      discovery: { status: 'Disputed', contested: ['H1'], refuted: ['H2'] },
    })
    const { research } = await f.board(token)
    const [check] = research.openChecks
    assert.equal(check.source, oid)
    assert.deepEqual(check.disputed, ['H1'])
    assert.isEmpty(check.open)
  })

  test('dissent on a finding’s cited measurement reopens the specific checklist item', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const examiner = await f.user('examiner')
    const measurement = { observation: sky, inputs: [sample] }
    const evidence = await f.submit(author.token, measurement)
    const oid = await f.openClaim(author.token, track)
    const original = f.finding(oid, track, 'M2')
    const finding = {
      ...original,
      metadata: { ...(original.metadata as Finding), evidence },
      links: [
        ...original.links!,
        { target: evidence, relation: 'uses_data' as const, why: 'Test this measurement.' },
      ],
    }
    const report = await f.submit(author.token, finding)
    await f.verify(peer.token, report, finding)
    const before = await f.board(author.token)
    assert.deepEqual(before.research.openChecks[0].supported, ['M2'])
    await f.verify(examiner.token, evidence, measurement, dissent)
    const after = await f.board(author.token)
    assert.deepEqual(after.research.openChecks[0].disputed, ['M2'])
    assert.isEmpty(after.research.openChecks[0].supported)
  })
})
