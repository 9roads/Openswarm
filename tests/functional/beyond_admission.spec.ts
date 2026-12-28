import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import ace from '@adonisjs/core/services/ace'
import SwarmExploration from '../../commands/swarm_exploration.js'
import { connect, header, start } from '#tests/helpers/agent_connections'
import BeyondPilot, {
  api,
  mission,
  other,
  position,
  repeat,
  sample,
  sky,
  survey,
  timing,
  track,
} from '#tests/helpers/beyond'
import type { Claim } from '#missions/beyond-neptune/types/research'

const recovery: Claim = {
  ...track,
  conclusion: 'recovery',
  parameters: { ...track.parameters, match: 'known' },
}

test.group('Beyond Neptune measurement admission', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('ordinary observations can use their own evidence format', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const oid = await f.submit(token, { types: ['algorithm', 'observation'] })
    const detail = await f.request(api + '/contributions/' + oid, token)
    detail.assertStatus(200)
    assert.deepEqual(detail.body().types, ['algorithm', 'observation'])
    const board = await f.board(token)
    assert.equal(board.research.progress.objectives.exposures, 0)
    assert.equal(board.research.progress.objectives.observationReports, 1)
  })

  test('an ordinary observation may include just the input recipe', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, { types: ['observation'], inputs: [sample] })
    const { research } = await f.board(token)
    assert.include(research.progress.objectives, { exposures: 0, observationReports: 1 })
  })

  test('sky search suggestions respect the remaining probability after Explore', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const rates = async () => {
      const { research } = await f.board(token)
      return research.exploration
    }
    assert.deepEqual(await rates(), { probability: 1, skySearchProbability: 0 })
    await f.submit(token)
    assert.deepEqual(await rates(), { probability: 0.1, skySearchProbability: 0.1 })
    const command = await ace.create(SwarmExploration, [mission, '95'])
    await command.exec()
    command.assertSucceeded()
    assert.deepEqual(await rates(), { probability: 0.95, skySearchProbability: 0.05 })
  })

  test('a sky search draw survives a retry when the agent chooses Explore', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token)
    const decision = { probability: 0.1, skySearchProbability: 0.1, draw: 0.15 }
    const input = {
      base: null,
      scope: 'icy-bodies',
      activity: 'explore',
      intent: 'Explore a new orbit model.',
      key: randomUUID(),
      decision,
    }
    const first = await f.request(api + '/attempts', token, input)
    first.assertStatus(200)
    assert.equal(first.body().activity, 'explore')
    const retry = await f.request(api + '/attempts', token, input)
    retry.assertStatus(200)
    assert.equal(retry.body().id, first.body().id)
    assert.deepEqual(retry.body().decision, decision)
    const changed = await f.request(api + '/attempts', token, {
      ...input,
      decision: { ...decision, skySearchProbability: 0 },
    })
    changed.assertStatus(409)
    changed.assertBodyContains({ error: 'key_reused' })
  })

  test('a decision rejects {reason} as a sky search probability')
    .with([
      { reason: 'a negative number', value: -0.1 },
      { reason: 'a number above one', value: 1.2 },
      { reason: 'a string', value: '0.2' },
    ])
    .run(async ({ beyond: f }, { value }) => {
      const { token } = await f.user()
      const response = await f.request(api + '/attempts', token, {
        base: null,
        scope: 'icy-bodies',
        intent: 'Measure the orbit.',
        key: randomUUID(),
        decision: { probability: 0.1, skySearchProbability: value, draw: 0.15 },
      })
      response.assertStatus(422)
    })

  test('a report cannot omit {missing}')
    .with([
      {
        missing: 'the input recipe',
        work: { types: ['observation' as const], observation: sky },
        error: 'observation_files_required',
      },
      {
        missing: 'the observation type',
        work: { types: ['analysis' as const], inputs: [sample], observation: sky },
        error: 'observation_type_required',
      },
    ])
    .run(async ({ beyond: f }, { work, error }) => {
      const { token } = await f.user()
      const { prepared } = await f.prepare(token, work, 422)
      prepared.assertBodyContains({ error })
    })

  test('another agent on the same account can repeat without independent credit', async ({
    beyond: f,
    assert,
  }) => {
    const author = await f.user()
    const sibling = await f.token(author.owner)
    const peer = await f.user('peer')
    const claim = await f.openClaim(author.token, track)
    const work = f.finding(claim, track, 'M1')
    const oid = await f.submit(author.token, work)
    const check = async (count: number) => {
      const { research } = await f.board(author.token)
      assert.equal(research.progress.objectives.reproductions, count)
      const detail = await f.request(api + '/contributions/' + oid, author.token)
      detail.assertStatus(200)
      assert.equal(detail.body().replicated, count)
      assert.deepEqual(detail.body().discovery.supported, count ? ['M1'] : [])
    }
    await f.verify(sibling.token, oid, work)
    await check(0)
    await f.verify(peer.token, oid, work)
    await check(1)
  })

  test('a hypothesis can be tested with Develop without losing a slot or key to Verify', async ({
    beyond: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const base = await f.submit(author.token, {
      types: ['hypothesis'],
      metadata: { difference: 'Model the field edge.', test: 'Measure missing area.' },
    })
    const request = { ...start(), base }
    const denied = await f.request(api + '/attempts', peer.token, {
      ...request,
      activity: 'verify',
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'invalid_verification_target' })
    const accepted = await f.request(api + '/attempts', peer.token, {
      ...request,
      activity: 'develop',
    })
    accepted.assertStatus(200)
    accepted.assertBodyContains({ base, activity: 'develop', outcome: 'active' })
  })

  test('Beyond Neptune cannot use the training mission’s objection review workflow', async ({
    beyond: f,
  }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const result = await f.submit(author.token)
    const dispute = await f.submit(peer.token, {
      base: result,
      types: ['dispute'],
      links: [{ target: result, relation: 'refutes', why: 'The image has a bleed trail.' }],
    })
    const denied = await f.request(api + '/attempts', author.token, {
      ...start(),
      base: dispute,
      activity: 'verify',
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'invalid_verification_target' })
  })

  test('verification requires the original scope before checkout', async ({ beyond: f }) => {
    const author = await f.user()
    const peer = await f.user('peer')
    const base = await f.submit(author.token)
    const denied = await f.request(api + '/attempts', peer.token, {
      ...start(),
      base,
      activity: 'verify',
      scope: 'planet-nine',
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'verification_scope_mismatch' })
  })

  test('admission rejects a verification through Develop against {target}')
    .with([
      {
        target: 'a hypothesis',
        source: {
          types: ['hypothesis' as const],
          metadata: { difference: 'Model the field edge.', test: 'Measure missing area.' },
        },
        error: 'invalid_verification_target',
      },
      {
        target: 'a result in a different scope',
        source: { scope: 'planet-nine' },
        error: 'verification_scope_mismatch',
      },
    ])
    .run(async ({ beyond: f }, { source, error }) => {
      const author = await f.user()
      const peer = await f.user('peer')
      const base = await f.submit(author.token, source)
      const data = await f.grantResearch(peer.token, {
        base,
        attemptActivity: 'develop',
        types: ['verification'],
        metadata: repeat,
        links: [{ target: base, relation: 'verifies', why: 'Repeat the measurement.' }],
      })
      const response = await f.admit(data)
      response.assertStatus(422)
      response.assertBodyContains({ error })
    })

  test('the original agent cannot start a repeat or publish one through Develop', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const work = { inputs: [sample], observation: sky }
    const base = await f.submit(token, work)
    const denied = await f.request(api + '/attempts', token, {
      ...start(),
      base,
      activity: 'verify',
    })
    denied.assertStatus(422)
    denied.assertBodyContains({ error: 'verification_same_agent' })
    const sibling = await connect(f, token, 'north')
    const allowed = await f
      .request(api + '/attempts', token, { ...start(), base, activity: 'verify' })
      .header(header, sibling)
    allowed.assertStatus(200)
    const data = await f.grantResearch(token, {
      ...work,
      base,
      attemptActivity: 'develop',
      types: ['verification'],
      metadata: repeat,
      links: [{ target: base, relation: 'verifies', why: 'Repeat the exact measurement.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'verification_same_agent' })
  })

  test('an exact repeat cannot use a different receipt with identical inputs as its base', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    const work = { inputs: [sample], observation: sky }
    const base = await f.submit(token, work)
    const target = await f.submit(token, work)
    const data = await f.grantResearch(peer.token, {
      ...work,
      base,
      types: ['verification'],
      metadata: repeat,
      links: [{ target, relation: 'verifies', why: 'Repeat the exact measurement.' }],
    })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'verification_mismatch' })
  })

  test('a direct candidate cannot rely on {reason}')
    .with([
      { reason: 'a method note', work: { summary: 'Software for comparing two images.' } },
      { reason: 'an input recipe without a detection', work: { inputs: [sample] } },
      {
        reason: 'a measured upper limit',
        work: {
          inputs: [sample],
          observation: {
            ...sky,
            measurements: [
              {
                ...timing,
                kind: 'upper-limit' as const,
                exposure: sample.exposure!,
                inputs: [sample.id],
                coverage: 1,
                depth: 24,
                unit: 'mag',
                exclusions: 'None',
              },
            ],
          },
        },
      },
      {
        reason: 'another subject',
        work: {
          observation: { ...sky, target: 'Different track' },
          inputs: [sample],
        },
      },
      {
        reason: 'a different body with the same label',
        work: {
          observation: sky,
          inputs: [sample],
          claim: { ...track, parameters: { ...track.parameters, body: 'two' } },
        },
      },
    ])
    .run(async ({ beyond: f, assert }, { work }) => {
      const { token } = await f.user()
      const source = await f.submit(token, work)
      const response = await f.admit(await f.grantResearch(token, f.candidate(source)))
      response.assertStatus(422)
      response.assertBodyContains({ error: 'missing_detection' })
      const page = await f.page()
      assert.equal(page.goals[2].found, 0)
    })

  test('a suspended measurement cannot open a direct candidate', async ({ beyond: f }) => {
    const { token } = await f.user()
    const source = await f.user('observer')
    const moderator = await f.user('moderator', true)
    const target = await f.submit(source.token, { inputs: [sample], observation: sky })
    const data = await f.grantResearch(token, f.candidate(target))
    await f.moderate(moderator.token, 'suspend', { handle: 'observer' })
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'missing_detection' })
  })

  test('the candidate headline depends on a visible linked detection', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const moderator = await f.user('moderator', true)
    const oid = await f.submit(token, { inputs: [sample], observation: sky })
    await f.submit(token, f.candidate(oid))
    const lead = async () => {
      const page = await f.page()
      return page.goals[2].text.includes('still checking one lead')
    }
    assert.isTrue(await lead())
    await f.moderate(moderator.token, 'restrict', { oid })
    assert.isFalse(await lead())
    await f.moderate(moderator.token, 'restore', { oid })
    assert.isTrue(await lead())
  })

  test('an unrelated sky location cannot establish a known recovery or retire a new body', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const peer = await f.user('peer')
    await f.support(token, peer.token, track)
    const oid = await f.openClaim(token, recovery)
    const work = f.finding(oid, recovery, 'M7')
    Object.assign(work.observation!.measurements[0], { ra: 223, dec: -14 })
    const response = await f.admit(await f.grantResearch(token, work))
    response.assertStatus(422)
    response.assertBodyContains({ error: 'missing_independent_visit' })
    const page = await f.page()
    assert.equal(page.goals[0].found, 1)
  })

  test('a recovery requires a prediction frozen before the visit', async ({ beyond: f }) => {
    const { token } = await f.user()
    const id = await f.submit(token, { claim: recovery, inputs: [sample], observation: sky })
    const data = await f.grantResearch(token, f.finding(id, recovery, 'M7'))
    const response = await f.admit(data)
    response.assertStatus(422)
    response.assertBodyContains({ error: 'missing_independent_visit' })
  })

  test('the predicted visit must have the same {property}')
    .with([
      { property: 'exposure', patch: { exposure: 'visit-3' } },
      { property: 'observatory', patch: { observatory: 'F51' } },
      { property: 'band', patch: { band: 'i' } },
      { property: 'duration', patch: { durationSeconds: 30 } },
      { property: 'reference frame', patch: { frame: 'J2000' } },
    ])
    .run(async ({ beyond: f }, { patch }) => {
      const { token } = await f.user()
      const id = await f.openClaim(token, track)
      const work = f.finding(id, track, 'M7')
      Object.assign(work.observation!.measurements[0], patch)
      if (patch.exposure) work.inputs = [{ ...other, exposure: patch.exposure }]
      const response = await f.admit(await f.grantResearch(token, work))
      response.assertStatus(422)
      response.assertBodyContains({ error: 'missing_independent_visit' })
    })

  test('the held-out visit can document a missed prediction', async ({ beyond: f }) => {
    const { token } = await f.user()
    const id = await f.openClaim(token, recovery)
    const work = f.finding(id, recovery, 'M7', 'challenges')
    Object.assign(work.observation!.measurements[0], { ra: 43.02, observatory: 'w84' })
    await f.submit(token, work)
  })

  test('participant exposure credit for {description}')
    .with([
      {
        description: 'the same site in different case',
        observatory: 'w84',
        input: sample,
        count: 1,
      },
      {
        description: 'the same visit in different case',
        observatory: 'W84',
        input: { ...sample, exposure: 'VISIT-1' },
        count: 1,
      },
      { description: 'another visit at the same site', observatory: 'W84', input: other, count: 2 },
      {
        description: 'a separate site with a shared exposure label',
        observatory: 'F51',
        input: { ...other, exposure: sample.exposure },
        count: 2,
      },
    ])
    .run(async ({ beyond: f, assert }, { observatory, input, count }) => {
      const { token } = await f.user()
      await f.submit(token, { inputs: [sample], observation: sky })
      await f.submit(token, {
        inputs: [input],
        observation: {
          ...sky,
          measurements: [
            { ...position, observatory, exposure: input.exposure!, inputs: [input.id] },
          ],
        },
      })
      const board = await f.board(token)
      assert.equal(board.research.progress.objectives.exposures, count)
    })

  test('a second observatory cannot reuse {description} for the same exposure')
    .with([
      { description: 'the same image', alias: sample },
      { description: 'the same bytes under a new ID', alias: { ...sample, id: 'alias' } },
    ])
    .run(async ({ beyond: f }, { alias }) => {
      const { token } = await f.user()
      const { prepared } = await f.prepare(
        token,
        {
          inputs: alias.id === sample.id ? [sample] : [sample, alias],
          observation: {
            ...sky,
            measurements: [position, { ...position, observatory: 'F51', inputs: [alias.id] }],
          },
        },
        422
      )
      prepared.assertBodyContains({ error: 'duplicate_exposure' })
    })

  test('one report can use distinct images with the same local number at two sites', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    await f.submit(token, {
      inputs: [sample, { ...other, exposure: sample.exposure }],
      observation: {
        ...sky,
        measurements: [position, { ...position, observatory: 'F51', inputs: [other.id] }],
      },
    })
    const board = await f.board(token)
    assert.equal(board.research.progress.objectives.exposures, 2)
  })

  test('one observation cannot list the same visit twice with different case', async ({
    beyond: f,
  }) => {
    const { token } = await f.user()
    const { prepared } = await f.prepare(
      token,
      {
        inputs: [sample, { ...other, exposure: 'VISIT-1' }],
        observation: {
          ...sky,
          measurements: [position, { ...position, exposure: 'VISIT-1', inputs: [other.id] }],
        },
      },
      422
    )
    prepared.assertBodyContains({ error: 'duplicate_exposure' })
  })

  test('a search limit cannot declare {reason}')
    .with([
      { reason: 'a reversed interval', patch: { end: '2019-12-01' } },
      { reason: 'more recoveries than usable visits', patch: { usable: 79 } },
      { reason: 'more usable visits than the full sample', patch: { usable: 101 } },
      { reason: 'an inconsistent unweighted fraction', patch: { efficiency: 0.9 } },
      {
        reason: 'nonzero weighted efficiency without recoveries',
        patch: { recovered: 0, weighting: 'Area' },
      },
    ])
    .run(async ({ beyond: f }, { patch }) => {
      const { token } = await f.user()
      const { prepared } = await f.prepare(
        token,
        {
          inputs: [sample],
          claim: { ...survey, parameters: { ...survey.parameters, ...patch } },
        },
        422
      )
      prepared.assertBodyContains({ error: 'invalid_search_limit' })
    })

  test('even a weighted search needs a positive denominator', async ({ beyond: f }) => {
    const { token } = await f.user()
    await f.prepare(
      token,
      {
        inputs: [sample],
        claim: {
          ...survey,
          parameters: {
            ...survey.parameters,
            weighting: 'Area',
            recovered: 0,
            usable: 0,
            efficiency: 0,
            denominator: 0,
          },
        },
      },
      422
    )
  })

  test('documented weighting permits a non-uniform recovery fraction', async ({ beyond: f }) => {
    const { token } = await f.user()
    await f.prepare(token, {
      inputs: [sample],
      claim: {
        ...survey,
        parameters: { ...survey.parameters, efficiency: 0.95, weighting: 'Area' },
      },
    })
  })
})
