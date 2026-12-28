import { test } from '@japa/runner'
import BeyondPilot, {
  api,
  track,
  sample,
  sky,
  position,
  physical,
  pattern,
  repeat,
  dissent,
  measurement,
  survey,
  other,
} from '#tests/helpers/beyond'
import type { Claim, Finding } from '#missions/beyond-neptune/types/research'
// Exact small recipes emitted by archive.py. No remote downloads or telescope pixels in CI.
import recipes from '../helpers/beyond_inputs.json' with { type: 'json' }

test.group('Beyond Neptune scientific evidence', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('an investigation cannot change objectives during admission', async ({ beyond: f }) => {
    const author = await f.user()
    const grant = await f.grantResearch(author.token, {
      attemptScope: 'icy-bodies',
      scope: 'planet-nine',
    })
    const response = await f.admit(grant)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'scope_mismatch' })
  })

  test('reject {reason} before reservation')
    .with([
      { reason: 'a numerical score', work: { score: 1 }, error: 'invalid_unscored_research' },
      {
        reason: 'an unknown objective',
        work: { scope: 'other', attemptScope: 'icy-bodies' },
        error: 'invalid_unscored_research',
      },
      { reason: 'a claim without evidence', work: { claim: physical }, error: 'missing_evidence' },
      {
        reason: 'unknown observation inputs',
        work: { observation: sky, inputs: [other] },
        error: 'invalid_observation_source',
      },
      {
        reason: 'a mismatched exposure',
        work: { observation: sky, inputs: [{ ...sample, exposure: 'other' }] },
        error: 'invalid_observation_source',
      },
      {
        reason: 'incomplete photometry',
        work: {
          observation: { ...sky, measurements: [{ ...position, flux: 100 }] },
          inputs: [sample],
        },
        error: 'incomplete_photometry',
      },
      {
        reason: 'a blind track without a false-alarm control',
        work: {
          claim: { ...track, parameters: { ...track.parameters, origin: 'blind' as const } },
          observation: sky,
          inputs: [sample],
        },
        error: 'invalid_track',
      },
      {
        reason: 'an orbital forecast without a frozen prediction',
        work: {
          claim: {
            ...pattern,
            conclusion: 'prediction' as const,
            parameters: { ...pattern.parameters, selection: 'Known fields' },
          },
          inputs: [sample],
        },
        error: 'missing_selection_or_prediction',
      },
      {
        reason: 'a dependency without its data link',
        work: { claim: { ...survey, dependencies: ['d'.repeat(40)] } },
        error: 'invalid_claim_links',
      },
    ])
    .run(async ({ beyond: f }, { work, error }) => {
      const { token } = await f.user()
      const { prepared } = await f.prepare(token, work, 422)
      prepared.assertBodyContains({ error })
    })

  test('a decisive finding cannot use {reason}')
    .with([
      { reason: 'a refutation without independence', patch: { outcome: 'rules-out' } },
      { reason: 'a failed control', patch: { controls: 'failed' } },
    ])
    .run(async ({ beyond: f }, { patch }) => {
      const { token } = await f.user()
      const oid = await f.openClaim(token, track)
      const work = f.finding(oid, track, 'M1')
      Object.assign((work.metadata as Finding).finding, patch)
      const { prepared } = await f.prepare(token, work, 422)
      prepared.assertBodyContains({ error: 'invalid_finding' })
    })

  test('a new reduction cannot stand in for the required new visit', async ({ beyond: f }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    const work = f.finding(oid, track, 'M7')
    const metadata = work.metadata as Finding
    metadata.finding.independent!.kind = 'reduction'
    const response = await f.admit(await f.grantResearch(token, work))
    response.assertStatus(422)
    response.assertBodyContains({ error: 'wrong_independent_test' })
  })

  test('an objection cannot be cleared by {reason}')
    .with([
      { reason: 'its author', self: true },
      { reason: 'a repeat of a different check', self: false },
    ])
    .run(async ({ beyond: f }, { self }) => {
      const { token } = await f.user()
      const peer = await f.user('peer')
      const oid = await f.openClaim(token, track)
      const objection = await f.submit(token, f.finding(oid, track, 'M1', 'challenges'))
      const reply = f.finding(oid, track, self ? 'M1' : 'M2')
      const data = await f.grantResearch(self ? token : peer.token, {
        ...reply,
        metadata: { ...reply.metadata, resolves: objection },
        links: [
          ...reply.links!,
          { target: objection, relation: 'builds_on', why: 'Review the objection.' },
        ],
      })
      const response = await f.admit(data)
      response.assertStatus(422)
      response.assertBodyContains({ error: 'invalid_resolution' })
    })

  test('revising a method does not create a claim history', async ({ beyond: f }) => {
    const { token } = await f.user()
    const oid = await f.submit(token)
    const data = await f.grantResearch(token, {
      types: ['correction'],
      claim: { ...physical, revisionOf: oid },
      inputs: [sample],
      links: [{ target: oid, relation: 'corrects', why: 'Revise the original claim.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'invalid_claim_revision' })
  })

  test('a measurement of a different target cannot support this finding', async ({ beyond: f }) => {
    const { token } = await f.user()
    const oid = await f.openClaim(token, track)
    const evidence = await f.submit(token, {
      observation: { ...sky, target: 'Different object' },
      inputs: [sample],
    })
    const report = f.finding(oid, track, 'M2')
    const data = await f.grantResearch(token, {
      ...report,
      metadata: { ...report.metadata, evidence },
      links: [
        ...report.links!,
        { target: evidence, relation: 'uses_data', why: 'Test this measurement.' },
      ],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'inapplicable_check' })
  })

  const visit = {
    ...position,
    exposure: '392753',
    inputs: ['392753-science', '392753-mask', '392753-weight'],
    utcMidpoint: '2014-12-29T04:50:30.473000000Z',
    ra: 113.16270159,
    dec: 22.91751552,
  }
  const decam = { inputs: recipes.inputs, observation: { target: 'C009', measurements: [visit] } }

  test('catalogue and image recipes preserve product digests and the exact observation time', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const oid = await f.submit(author.token, decam)
    const page = await f.page('/research/' + oid)
    assert.deepEqual(
      page.entry.inputs.map((i: { sha256: string }) => i.sha256),
      recipes.inputs.map((i) => i.sha256)
    )
    assert.equal(page.entry.measurements[0].utcMidpoint, visit.utcMidpoint)
  })

  test('an incompatible observatory cannot label a DECam exposure', async ({ beyond: f }) => {
    const { token } = await f.user()
    const { prepared } = await f.prepare(
      token,
      {
        ...decam,
        observation: { target: 'C009', measurements: [{ ...visit, observatory: 'F51' }] },
      },
      422
    )
    prepared.assertBodyContains({ error: 'invalid_observation_site' })
  })

  test('a DECam measurement matches the same predicted site under its CTIO label', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const opening = f.opening(track)
    Object.assign(opening.observation!.measurements[1], {
      observatory: 'CTIO',
      exposure: visit.exposure,
      utcMidpoint: visit.utcMidpoint,
      ra: visit.ra,
      dec: visit.dec,
    })
    const oid = await f.submit(token, opening)
    const work = f.finding(oid, track, 'M7')
    const finding = work.metadata as Finding
    finding.finding.independent!.inputs = visit.inputs
    await f.submit(token, {
      ...work,
      inputs: recipes.inputs.slice(1, 4),
      observation: { target: track.subject, measurements: [visit] },
    })
  })

  test('one DECam visit has one credit while either measurement remains public', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.submit(author.token, decam)
    await f.submit(peer.token, {
      ...decam,
      observation: { target: 'C009', measurements: [{ ...visit, observatory: 'CTIO' }] },
    })
    const mod = await f.user('moderator', true)
    await f.moderate(mod.token, 'restrict', { oid })
    const oneVisible = await f.board(author.token)
    assert.equal(oneVisible.research.progress.objectives.exposures, 1)
    await f.moderate(mod.token, 'restore', { oid })
    const bothVisible = await f.board(author.token)
    assert.equal(bothVisible.research.progress.objectives.exposures, 1)
    await f.moderate(mod.token, 'suspend', { handle: 'peer' })
    await f.moderate(mod.token, 'restrict', { oid })
    const noVisible = await f.board(author.token)
    assert.equal(noVisible.research.progress.objectives.exposures, 0)
    await f.moderate(mod.token, 'reinstate', { handle: 'peer' })
    const reinstated = await f.board(author.token)
    assert.equal(reinstated.research.progress.objectives.exposures, 1)
  })

  test('the archive recipe rejects {reason}')
    .with([
      {
        index: 1,
        patch: { constituents: ['00392753'] },
        reason: 'a padded DECam exposure number in a stack',
        error: 'invalid_detector_product',
      },
      {
        index: 0,
        patch: { sha256: sample.sha256 },
        reason: 'changed catalogue bytes',
        error: 'changed_archive_input',
      },
      {
        index: 1,
        patch: { detector: '19' },
        reason: 'a different detector',
        error: 'invalid_detector_product',
      },
      {
        index: 1,
        patch: { selection: 'another field' },
        reason: 'a shifted cutout',
        error: 'invalid_detector_product',
      },
      {
        index: 1,
        patch: { planes: ['weight'] },
        reason: 'a substituted plane',
        error: 'invalid_detector_product',
      },
      {
        index: 1,
        patch: { providerChecksum: 'wrong' },
        reason: 'a changed provider checksum',
        error: 'invalid_attribution',
      },
      { index: 0, patch: { terms: 'CC0' }, reason: 'changed terms', error: 'invalid_attribution' },
      {
        index: 4,
        patch: { bytes: 42 },
        reason: 'an indexed product with a wrong size',
        error: 'unknown_pinned_input',
      },
      {
        index: 4,
        patch: { product: 'not-in-release.csv' },
        reason: 'an unreviewed archive product',
        error: 'unknown_pinned_input',
      },
      {
        index: 4,
        patch: { selection: 'opaque subset' },
        reason: 'a partial table as a complete record',
        error: 'invalid_catalogue_selection',
      },
    ])
    .run(async ({ beyond: f }, { index, patch, error }) => {
      const author = await f.user()
      const { prepared } = await f.prepare(
        author.token,
        { inputs: [{ ...recipes.inputs[index], ...patch }] },
        422
      )
      prepared.assertBodyContains({ error })
    })

  test('an unresolved attribution still needs a real calendar date', async ({ beyond: f }) => {
    const { token } = await f.user()
    await f.prepare(
      token,
      {
        claim: {
          ...track,
          parameters: { ...track.parameters, match: 'unresolved', checkedOn: '2024-02-31' },
        },
        inputs: [sample],
        observation: sky,
      },
      422
    )
  })

  test('a conclusive peer repeat rejects {reason}')
    .with([
      { reason: 'failed controls', patch: { controls: 'failed' } },
      { reason: 'unavailable files', patch: { access: 'unavailable' } },
    ])
    .run(async ({ beyond: f }, { patch }) => {
      const source = await f.user()
      const peer = await f.user('peer')
      const oid = await f.submit(source.token)
      const { prepared } = await f.prepare(
        peer.token,
        {
          base: oid,
          types: ['verification'],
          metadata: { repeat: { ...repeat.repeat, ...patch } },
          links: [{ target: oid, relation: 'verifies', why: 'Repeat the exact measurement.' }],
        },
        422
      )
      prepared.assertBodyContains({ error: 'invalid_repeat' })
    })

  test('the independent sample cannot reuse {reason}')
    .with([
      { reason: 'a hash from the fit', patch: { sha256: sample.sha256 } },
      { reason: 'a fitted product and selection', patch: { product: sample.product } },
      { reason: 'an input visit in a stack', patch: { constituents: [sample.exposure!] } },
      { reason: 'the exposure itself', patch: { exposure: sample.exposure } },
      { reason: 'a renamed visit in a stack', patch: { constituents: ['VISIT-1'] } },
      { reason: 'the fitted visit with different case', patch: { exposure: 'VISIT-1' } },
    ])
    .run(async ({ beyond: f }, { patch }) => {
      const a = await f.user()
      const oid = await f.submit(a.token, { claim: survey, inputs: [sample] })
      const data = await f.grantResearch(a.token, {
        ...f.finding(oid, survey, 'S4'),
        inputs: [{ ...other, ...patch }],
      })
      const result = await f.admit(data)
      result.assertStatus(422)
      result.assertBodyContains({ error: 'overlapping_inputs' })
    })

  test('comparison shows the search method declared in a survey claim', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const claim = await f.submit(token, { claim: survey, inputs: [sample] })
    const finding = await f.submit(token, f.finding(claim, survey, 'S1'))
    const comparison = await f.request(
      api + '/compare?oids[]=' + claim + '&oids[]=' + finding,
      token
    )
    comparison.assertStatus(200)
    const [original, check] = comparison.body().items
    assert.include(original, {
      oid: claim,
      method: survey.parameters.method,
      declaredOutcome: null,
    })
    assert.include(check, { oid: finding, method: measurement.method, declaredOutcome: 'supports' })
  })

  test('comparison separates declared findings and dissent from automatic outcomes', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const oid = await f.openClaim(author.token, track)
    const work = f.finding(oid, track, 'M1')
    const finding = await f.submit(author.token, work)
    const verification = await f.verify(peer.token, finding, work, {
      repeat: { ...dissent.repeat, method: 'Recount on the same frames' },
    })
    const url = api + '/compare?oids[]=' + finding + '&oids[]=' + verification
    const comparison = await f.request(url, author.token)
    comparison.assertStatus(200)
    const [original, review] = comparison.body().items
    assert.include(original, {
      oid: finding,
      method: measurement.method,
      declaredOutcome: 'supports',
      outcome: 'unscored',
    })
    assert.include(review, {
      oid: verification,
      method: 'Recount on the same frames',
      declaredOutcome: 'disagrees',
      outcome: 'unscored',
    })
    assert.notProperty(review, 'metadata')
  })

  test('replication compares to the original {reason}')
    .with([
      { reason: 'units', patch: { unit: 'percent' } },
      { reason: 'denominator', patch: { denominator: 73 } },
      { reason: 'tolerance', patch: { value: 40 } },
    ])
    .run(async ({ beyond: f }, { patch }) => {
      const a = await f.user()
      const b = await f.user('peer')
      const oid = await f.submit(a.token, { claim: track, inputs: [sample], observation: sky })
      const finding = await f.submit(a.token, f.finding(oid, track, 'M1'))
      const data = await f.grantResearch(b.token, {
        base: finding,
        types: ['verification'],
        metadata: { repeat: { ...repeat.repeat, ...patch } },
        links: [{ target: finding, relation: 'verifies', why: 'Check the comparison.' }],
      })
      const response = await f.admit(data)
      response.assertStatus(422)
      response.assertBodyContains({ error: 'invalid_repeat_comparison' })
    })

  test('a claim cannot {reason}')
    .with([
      {
        reason: 'identify a different body as an alias',
        error: 'invalid_association',
        variant: 'alias',
      },
      {
        reason: 'attribute a size estimate to another orbit',
        error: 'different_body',
        variant: 'size',
      },
      {
        reason: 'use a result as a frozen prediction',
        error: 'missing_frozen_prediction',
        variant: 'hypothesis',
      },
    ])
    .run(async ({ beyond: f }, { variant, error }) => {
      const a = await f.user()
      const oid = await f.submit(a.token, { claim: track, inputs: [sample], observation: sky })
      const options: Record<string, Claim> = {
        alias: {
          ...track,
          dependencies: [oid],
          parameters: { ...track.parameters, body: 'two', association: 'alias', sameAs: oid },
        },
        size: {
          ...physical,
          dependencies: [oid],
          parameters: { ...physical.parameters, body: 'two' },
        },
        hypothesis: {
          ...pattern,
          conclusion: 'prediction',
          dependencies: [oid],
          parameters: {
            ...pattern.parameters,
            prediction: oid,
            selection: 'Footprint and efficiency',
          },
        },
      }
      const data = await f.grantResearch(a.token, {
        claim: options[variant],
        links: [{ target: oid, relation: 'uses_data', why: 'Check linkage.' }],
      })
      const response = await f.admit(data)
      response.assertStatus(422)
      response.assertBodyContains({ error })
    })

  test('another challenge cannot resolve an objection', async ({ beyond: f }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const oid = await f.submit(a.token, { claim: track, inputs: [sample], observation: sky })
    const objection = f.finding(oid, track, 'M1', 'challenges')
    const prior = await f.submit(a.token, objection)
    const response = await f.prepare(
      b.token,
      {
        ...objection,
        metadata: { ...(objection.metadata as Finding), resolves: prior },
        links: [
          ...objection.links!,
          { target: prior, relation: 'builds_on', why: 'Another challenge.' },
        ],
      },
      422
    )
    response.prepared.assertBodyContains({ error: 'invalid_finding' })
  })

  test('a dispute propagates through linked claims, a restriction removes the source and restoration recalculates both', async ({
    beyond: f,
    assert,
  }) => {
    const a = await f.user()
    const b = await f.user('peer')
    const mod = await f.user('moderator', true)
    const raw = await f.submit(a.token, { inputs: [sample], observation: sky })
    const orbit = await f.support(a.token, b.token, { ...pattern, dependencies: [raw] })
    const size = await f.support(
      a.token,
      b.token,
      { ...physical, dependencies: [orbit] },
      'dwarf-planets'
    )
    const inspect = async () => {
      const res = await f.request(api + '/contributions/' + size, b.token)
      res.assertStatus(200)
      return res.body().discovery
    }
    const opening = await inspect()
    assert.equal(opening.status, 'Supported')
    await f.submit(b.token, {
      base: raw,
      types: ['dispute'],
      links: [{ target: raw, relation: 'refutes', why: 'Recheck the centroid.' }],
    })
    const contested = await inspect()
    assert.equal(contested.status, 'Disputed')
    assert.isTrue(contested.blocked)
    await f.moderate(mod.token, 'resolve', { oid: raw })
    const resolved = await inspect()
    assert.equal(resolved.status, 'Supported')
    await f.moderate(mod.token, 'restrict', { oid: raw })
    const missing = await inspect()
    assert.equal(missing.status, 'Investigating')
    assert.isTrue(missing.blocked)
    await f.moderate(mod.token, 'restore', { oid: raw })
    const restored = await inspect()
    assert.equal(restored.status, 'Supported')
    assert.isFalse(restored.blocked)
  })
})
