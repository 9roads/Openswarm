import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import { api as tracklets } from '#tests/helpers/pilot'
import db from '@adonisjs/lucid/services/db'
import BeyondPilot, { api, mission, sample, sky, track, position } from '#tests/helpers/beyond'
import {
  conclusions,
  questions,
  standards,
  checklistVersions,
} from '#missions/beyond-neptune/standards'
import {
  claimValidator,
  findingValidator,
  observationValidator,
  inputsValidator,
  repeatValidator,
} from '#missions/beyond-neptune/records'

const report = {
  v: 1,
  scope: 'icy-bodies',
  types: ['observation'],
  summary: 'Measured three rows.',
  links: [],
}

test.group('Beyond Neptune research drafts', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('the schema list and contribution fields follow the selected mission', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const index = await f.schema(token)
    assert.deepEqual(index.schemas, [
      'contribution',
      'inputs',
      'observation',
      'discovery',
      'finding',
      'verification',
    ])
    const record = await f.schema(token, 'contribution')
    assert.deepEqual(record.schema.properties.scope.enum, index.scopes)
    assert.notProperty(record.schema.properties, 'score')
    assert.includeMembers(record.schema.required, ['summary', 'types', 'links'])
    assert.equal(record.schema.if.properties.types.contains.const, 'hypothesis')
    assert.deepEqual(record.schema.then.properties.metadata.required, ['difference', 'test'])
    assert.isTrue(record.schema.then.properties.metadata.additionalProperties)
    const other = await f.request(tracklets + '/schemas/contribution', token)
    other.assertStatus(200)
    assert.property(other.body().schema.properties, 'score')
    assert.include(other.body().schema.properties.scope.enum, 'toy-01')
    assert.notInclude(other.body().schema.properties.scope.enum, 'icy-bodies')
    const absent = await f.request(tracklets + '/schemas/discovery', token)
    absent.assertStatus(404)
  })

  test('inputs distinguish shared slices from external bytes', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const inputs = await f.schema(token, 'inputs')
    assert.deepEqual(await inputsValidator.validate(inputs.example), inputs.example)
    const branches = inputs.schema.properties.inputs.items.oneOf
    assert.includeMembers(branches[0].required, ['id', 'share'])
    assert.includeMembers(branches[1].required, ['id', 'bytes', 'sha256'])
  })

  test('unfiltered observation schema retains all visit types and the range of sky positions', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { schema } = await f.schema(token, 'observation')
    const visits = schema.properties.measurements.items.oneOf
    assert.lengthOf(visits, 4)
    for (const { properties } of visits) {
      assert.equal(properties.durationSeconds.exclusiveMinimum, 0)
      if (!['detection', 'prediction'].includes(properties.kind.enum[0])) continue
      assert.equal(properties.ra.exclusiveMaximum, 360)
      assert.equal(properties.dec.minimum, -90)
      assert.equal(properties.dec.maximum, 90)
    }
  })

  test('observation schema selects {kind}')
    .with([
      { kind: 'detection', field: 'publishedSource' },
      { kind: 'prediction', field: 'radiusArcsec' },
      { kind: 'upper-limit', field: 'depth' },
      { kind: 'unusable', field: 'reason' },
    ])
    .run(async ({ beyond: f, assert }, { kind, field }) => {
      const { token } = await f.user()
      const visit = await f.schema(token, 'observation', kind)
      assert.deepEqual(await observationValidator.validate(visit.example), visit.example)
      assert.equal(visit.example.measurements[0].kind, kind)
      const row = visit.schema.properties.measurements.items
      assert.deepEqual(row.properties.kind.enum, [kind])
      assert.includeMembers(row.required, ['kind', 'utcMidpoint', field])
      assert.equal(row.properties.utcMidpoint.format, 'date-time')
      assert.isTrue(new RegExp(row.properties.utcMidpoint.pattern).test('2020-01-01T00:00:00.123Z'))
      assert.isFalse(
        new RegExp(row.properties.utcMidpoint.pattern).test('2020-01-01T00:00:00+02:00')
      )
      if (kind === 'detection')
        assert.deepEqual(row.dependencies, {
          flux: ['fluxError', 'fluxUnit'],
          fluxError: ['flux'],
          fluxUnit: ['flux'],
        })
    })

  test('the discovery index lists each conclusion once', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const claims = await f.schema(token, 'discovery')
    assert.sameMembers(
      claims.options.flatMap((o: { conclusions: string[] }) => o.conclusions),
      [...conclusions]
    )
  })

  test('discovery schema and checklist select {conclusion}')
    .with(conclusions.map((conclusion) => ({ conclusion })))
    .run(async ({ beyond: f, assert }, { conclusion }) => {
      const { token } = await f.user()
      const claim = await f.schema(token, 'discovery', conclusion)
      assert.equal(claim.example.conclusion, conclusion)
      assert.deepEqual(await claimValidator.validate(claim.example), claim.example)
      assert.deepEqual(claim.schema.properties.conclusion.enum, [conclusion])
      assert.deepEqual(
        claim.checklist.items,
        standards[conclusion].items.map((item) => ({ item, ...questions[item] }))
      )
      assert.equal(claim.checklist.version, checklistVersions[conclusion] ?? 1)
      assert.deepEqual(claim.checklist.independent, {
        item: standards[conclusion].at,
        kind: standards[conclusion].test,
      })
      for (const field of claim.schema.properties.parameters.required)
        assert.property(claim.example.parameters, field)
    })

  test('the {conclusion} schema requires its additional evidence')
    .with([
      { conclusion: 'distant-mover', fields: ['orbit', 'model', 'alternatives', 'nextPosition'] },
      {
        conclusion: 'planet-nine-candidate',
        fields: ['orbit', 'model', 'alternatives', 'nextPosition'],
      },
      { conclusion: 'mass', fields: ['massEvidence'] },
      { conclusion: 'dwarf-candidate', fields: ['component', 'criteria'] },
      { conclusion: 'population', fields: ['selection'] },
      { conclusion: 'prediction', fields: ['selection', 'prediction'] },
    ])
    .run(async ({ beyond: f, assert }, { conclusion, fields }) => {
      const { token } = await f.user()
      const { schema } = await f.schema(token, 'discovery', conclusion)
      assert.includeMembers(schema.properties.parameters.required, fields)
    })

  test('a new object requires a trans-Neptunian orbit and excludes known matches without changing a position', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const discovery = await f.schema(token, 'discovery', 'new-tno')
    const tno = discovery.schema.properties.parameters
    assert.includeMembers(tno.required, ['orbit', 'transNeptunian'])
    assert.isTrue(tno.properties.transNeptunian.const)
    assert.notInclude(tno.properties.match.enum, 'known')
    assert.deepInclude(tno.allOf, {
      if: { properties: { association: { const: 'alias' } } },
      then: { required: ['sameAs'] },
      else: { not: { required: ['sameAs'] } },
    })
    assert.deepInclude(tno.allOf, {
      if: { properties: { match: { enum: ['known', 'none'] } } },
      then: { required: ['catalogue', 'checkedOn'] },
    })
    assert.deepInclude(tno.allOf, {
      if: { properties: { origin: { const: 'blind' } } },
      then: { required: ['falseAlarm'] },
    })
    const measurement = await f.schema(token, 'discovery', 'position')
    const location = measurement.schema.properties.parameters
    assert.notInclude(location.required, 'orbit')
    assert.include(location.properties.match.enum, 'known')
  })

  test('a finding describes the selected question and which claims require its independent test', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const finding = await f.schema(token, 'finding', 'M7')
    assert.deepEqual(finding.question, questions.M7)
    assert.equal(finding.example.finding.item, 'M7')
    assert.deepInclude(finding.schema.properties.finding.allOf, {
      if: { properties: { outcome: { const: 'rules-out' } } },
      then: { required: ['independent'] },
    })
    assert.deepInclude(finding.schema.properties.finding.allOf, {
      if: { properties: { controls: { const: 'passed' } } },
      else: { properties: { outcome: { const: 'inconclusive' } } },
    })
    assert.deepEqual(finding.schema.properties.finding.properties.item.enum, ['M7'])
    assert.deepInclude(finding.appliesTo, { conclusion: 'new-tno', independent: 'prediction' })
    assert.deepEqual(await findingValidator.validate(finding.example), finding.example)
    const all = await f.schema(token, 'finding')
    assert.sameMembers(all.schema.properties.finding.properties.item.enum, Object.keys(questions))
  })

  test('verification gives repeat metadata for the contribution', async ({ beyond: f, assert }) => {
    const { token } = await f.user()
    const verification = await f.schema(token, 'verification')
    assert.include(verification, { file: 'swarm.json', path: 'metadata' })
    const condition = verification.schema.properties.repeat
    assert.deepEqual(condition.if.properties, {
      controls: { const: 'passed' },
      access: { not: { const: 'unavailable' } },
    })
    assert.equal(condition.else.properties.outcome.const, 'inconclusive')
    assert.deepEqual(await repeatValidator.validate(verification.example), verification.example)
  })

  test('unknown schema selection {query} is refused')
    .with(
      [
        'discovery?variant=other',
        'finding?variant=constructor',
        'unknown',
        'bad.name',
        'Discovery',
        'x'.repeat(49),
        'inputs?variant=other',
        'contribution?variant=M7',
        'observation?variant=other',
      ].map((query) => ({ query }))
    )
    .run(async ({ beyond: f }, { query }) => {
      const { token } = await f.user()
      const response = await f.request(api + '/schemas/' + query, token)
      response.assertStatus(404)
    })

  test('a malformed schema variant fails query validation', async ({ beyond: f }) => {
    const { token } = await f.user()
    const invalid = await f.request(api + '/schemas/finding?variant=M7.invalid', token)
    invalid.assertStatus(422)
  })

  test('checking a staged {kind} report never reserves, publishes or renews an attempt')
    .with([
      { kind: 'free-form', extra: {} },
      {
        kind: 'structured',
        extra: { 'inputs.json': { inputs: [sample] }, 'observation.json': sky },
      },
    ])
    .run(async ({ beyond: f, assert }, { extra }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      const resume = () => f.request(api + '/attempts/' + id + '/resume', token, {})
      const before = await resume()
      before.assertStatus(200)
      const response = await f.request(
        api + '/attempts/' + id + '/validations',
        token,
        f.draft(report, extra)
      )
      response.assertStatus(200)
      response.assertBody({ valid: true, errors: [] })
      const after = await resume()
      after.assertStatus(200)
      assert.deepEqual(after.body(), before.body())
      const history = await f.request(api + '/pushes?attempt=' + id, token)
      history.assertBodyContains({ submissions: [] })
      const board = await f.board(token)
      assert.isEmpty(board.items)
      // A reserved upload is private until a push, so the public board cannot prove this.
      assert.isEmpty(await db.from('research_transfers').where({ mission }))
    })

  test('draft validation refuses a {lease} lease')
    .with([{ lease: 'foreign' }, { lease: 'stale' }])
    .run(async ({ beyond: f }, { lease }) => {
      const author = await f.user()
      const { id } = await f.start(author.token)
      const peer = await f.user('peer')
      const response = await f.request(
        api + '/attempts/' + id + '/validations',
        lease === 'foreign' ? peer.token : author.token,
        { ...f.draft(report), generation: lease === 'foreign' ? 1 : 2 }
      )
      response.assertStatus(409)
      response.assertBodyContains({ error: 'lease_lost' })
    })

  test('an invalid artifact pointer identifies its own file on a different mission', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { id } = await f.attempt(token, null, 'mosaic')
    const response = await f.request(
      '/api/v1/missions/mosaic/attempts/' + id + '/validations',
      token,
      {
        generation: 1,
        base: null,
        files: {
          'swarm.json': JSON.stringify({ ...report, scope: 'diamond', types: ['analysis'] }),
          'grid.json': JSON.stringify({ rows: ['00100', '01110', '11111', '01110', '00100'] }),
          'evidence.json': JSON.stringify({
            v: 1,
            artifact: randomUUID(),
            sha256: 'f'.repeat(64),
            size: 1,
            mediaType: 'text/plain',
            extra: 'unexpected',
          }),
        },
      }
    )
    response.assertStatus(200)
    assert.include(response.body().errors[0], { file: 'evidence.json', code: 'unexpected_fields' })
  })

  test('invalid {field} identifies {file} without publishing')
    .with([
      { file: 'swarm.json', field: 'types', record: { ...report, types: [] } },
      { file: 'inputs.json', field: 'inputs', extra: { 'inputs.json': { inputs: [] } } },
      {
        file: 'observation.json',
        field: 'target',
        extra: { 'inputs.json': { inputs: [sample] }, 'observation.json': { ...sky, target: '' } },
      },
      {
        file: 'discovery.json',
        field: 'subject',
        record: { ...report, types: ['analysis'] },
        extra: { 'discovery.json': { ...track, subject: '' } },
      },
      {
        file: 'swarm.json',
        field: 'metadata.discovery',
        record: { ...report, types: ['analysis'], metadata: { finding: {} } },
      },
      { file: 'swarm.json', field: 'scope', record: { ...report, scope: 'planet-nine' } },
      { file: 'swarm.json', field: 'score', record: { ...report, score: 1 } },
      {
        file: 'swarm.json',
        field: 'links',
        record: {
          ...report,
          links: [{ relation: 'tests', target: 'a'.repeat(40), why: 'Tested it.' }],
        },
      },
    ])
    .run(async ({ beyond: f, assert }, { file, field, record = report, extra }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      const error = await f.draftError(token, id, f.draft(record, extra))
      assert.include(error, { file, field })
      assert.isNotEmpty(error.message)
    })

  test('a moving object draft explains the requirement for {parameter}')
    .with([
      { parameter: 'falseAlarm', change: { origin: 'blind' } },
      { parameter: 'sameAs', change: { association: 'alias' } },
      { parameter: 'catalogue', change: { catalogue: undefined } },
      { parameter: 'checkedOn', change: { checkedOn: undefined } },
      { parameter: 'orbit', change: { orbit: undefined } },
      { parameter: 'match', change: { match: 'known' } },
      { parameter: 'transNeptunian', change: { transNeptunian: false } },
      { parameter: 'model', change: {}, conclusion: 'distant-mover' },
    ])
    .run(async ({ beyond: f, assert }, { parameter, change, conclusion = track.conclusion }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      const input = f.draft(report, {
        'inputs.json': { inputs: [sample] },
        'observation.json': sky,
        'discovery.json': { ...track, conclusion, parameters: { ...track.parameters, ...change } },
      })
      const error = await f.draftError(token, id, input)
      assert.include(error, {
        file: 'discovery.json',
        field: 'parameters.' + parameter,
        code: 'invalid_track',
      })
      assert.notEqual(error.message, 'invalid track')
    })

  test('a draft reports {code} against {file}')
    .with([
      {
        file: 'inputs.json',
        code: 'observation_files_required',
        extra: { 'discovery.json': track },
      },
      {
        file: 'swarm.json',
        code: 'observation_type_required',
        extra: { 'inputs.json': { inputs: [sample] }, 'observation.json': sky },
        types: ['analysis'],
      },
      {
        file: 'observation.json',
        code: 'invalid_longitude',
        extra: {
          'inputs.json': { inputs: [sample] },
          'observation.json': { ...sky, measurements: [{ ...position, ra: 360 }] },
        },
      },
      {
        file: 'observation.json',
        code: 'incomplete_photometry',
        extra: {
          'inputs.json': { inputs: [sample] },
          'observation.json': { ...sky, measurements: [{ ...position, flux: 3 }] },
        },
      },
      {
        file: 'discovery.json',
        code: 'missing_evidence',
        extra: { 'discovery.json': track },
        types: ['analysis'],
      },
    ])
    .run(async ({ beyond: f, assert }, { file, code, extra, types = report.types }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      assert.include(await f.draftError(token, id, f.draft({ ...report, types }, extra)), {
        file,
        code,
      })
    })

  test('a draft rejects {problem} in the original file')
    .with([
      {
        problem: 'duplicate keys',
        file: 'inputs.json',
        raw: '{"inputs":[],"inputs":[]}',
        code: 'unsafe_or_invalid_json',
      },
      {
        problem: 'malformed JSON',
        file: 'observation.json',
        raw: '{"target":',
        code: 'unsafe_or_invalid_json',
      },
      {
        problem: 'oversized UTF-8 data',
        file: 'inputs.json',
        raw: JSON.stringify({ input: '測'.repeat(6000) }),
        code: 'record_limit',
      },
    ])
    .run(async ({ beyond: f, assert }, { file, raw, code }) => {
      const { token } = await f.user()
      const { id } = await f.start(token)
      const draft = f.draft(report)
      draft.files[file] = raw
      const error = await f.draftError(token, id, draft)
      assert.include(error, { file, code })
      assert.notInclude(error.message, raw)
    })

  test('a draft rejects a staged record that disagrees with the manifest', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const { id } = await f.start(token)
    const bad = f.draft(report)
    bad.manifest.at(-1)!.bytes++
    assert.include(await f.draftError(token, id, bad), { code: 'invalid_manifest' })
  })

  test('drafts run the same evidence and checklist checks as admission', async ({
    beyond: f,
    assert,
  }) => {
    const { token } = await f.user()
    const claim = await f.openClaim(token, track)
    const attempt = await f.start(token)
    const work = f.finding(claim, track, 'M1')
    const record = { ...report, types: ['analysis'], metadata: work.metadata, links: work.links }
    const path = api + '/attempts/' + attempt.id + '/validations'
    const valid = await f.request(path, token, f.draft(record))
    valid.assertBody({ valid: true, errors: [] })
    const wrong = f.finding(claim, track, 'H1')
    const invalid = await f.request(path, token, f.draft({ ...record, metadata: wrong.metadata }))
    assert.equal(invalid.body().errors[0].code, 'inapplicable_check')
    const badTest = await f.request(
      path,
      token,
      f.draft({ ...report, links: [{ target: claim, relation: 'tests', why: 'Check the claim.' }] })
    )
    assert.equal(badTest.body().errors[0].code, 'invalid_test')
  })
})
