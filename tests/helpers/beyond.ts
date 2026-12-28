import type { Page } from 'playwright'
import editorConfig from '#config/editor'
import { randomUUID } from 'node:crypto'
import { getActiveTestOrFail } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import LfsPilot, { pointer } from '#tests/helpers/lfs'
import Pilot from '#tests/helpers/pilot'
import ResearchTree, { researchPolicy, attributes } from '#lib/research_tree'
import { digest } from '#lib/protocol'
import type { ResearchRecord } from '#lib/protocol'
import type { Admission } from '#validators/publication'
import { standards } from '#missions/beyond-neptune/standards'
import type {
  Claim,
  Finding,
  Repeat,
  Input,
  Observation,
} from '#missions/beyond-neptune/types/research'
import type { BeyondCheck, BeyondWork as Work } from '#tests/helpers/types'
import type { Item } from '#missions/beyond-neptune/types/research'

export function openGoal(page: Page, name: string) {
  const heading = page.getByRole('heading', { name, exact: true })
  return page.getByRole('article').filter({ has: heading }).getByRole('link').click()
}

export const mission = 'beyond-neptune'
export const api = '/api/v1/missions/' + mission
export const instructions = '5'.repeat(40)
const sharedSample = {
  id: 'calibration',
  source: 'control',
  release: 'A',
  product: 'A-1',
  planes: ['science'],
  exposure: 'visit-1',
  reduction: 'v1',
  detector: '3',
  selection: 'Entire test frame',
  transform: 'none',
  tool: 'reference',
  attribution: 'Test calibration',
  terms: 'Public domain',
}
export const sample: Input = { ...sharedSample, bytes: 112, sha256: digest('control') }

export function sharedSlice(sizes: number[], tag = 'science'): Work {
  const extra: Record<string, string> = {}
  const inputs = sizes.map((bytes, i) => {
    const id = tag + '-' + i
    const sha256 = digest(id)
    const path = 'data/' + id + '.fits'
    extra[path] = pointer({ oid: sha256, size: bytes })
    return {
      ...sharedSample,
      id,
      share: { path, permission: 'Synthetic CC0 test data' },
    }
  })
  return { inputs, extra }
}

export const other: Input = {
  ...sample,
  id: 'held-out',
  exposure: 'visit-2',
  product: 'A-2',
  sha256: digest('held out'),
}
export const timing = {
  nativeTime: '58849.0',
  durationSeconds: 90,
  utcMidpoint: '2020-01-01T00:00:00Z',
  scale: 'UTC' as const,
  observatory: 'W84',
  band: 'r',
  method: 'PSF fit',
}
export const position = {
  ...timing,
  kind: 'detection' as const,
  inputs: ['calibration'],
  exposure: 'visit-1',
  ra: 43,
  dec: 14,
  sigmaArcsec: 0.15,
  frame: 'ICRS' as const,
  publishedSource: 'Published control table',
}
export const sky: Observation = { target: 'Test track', measurements: [position] }
export const survey: Extract<Claim, { type: 'search-limit' }> = {
  type: 'search-limit',
  subject: 'Survey A',
  claim: 'No survivors in this calibrated search.',
  conclusion: 'exclusion',
  dependencies: [],
  parameters: {
    region: 'Test field',
    start: '2020-01-01',
    end: '2021-01-01',
    model: 'Reference orbit sample',
    method: 'Blind linkage',
    denominator: 100,
    usable: 90,
    recovered: 80,
    efficiency: 0.8,
    survivors: 0,
    uncertainty: 'Bootstrap interval',
    exclusions: 'Dead chips omitted',
  },
}
export const track: Extract<Claim, { type: 'moving-object' }> = {
  type: 'moving-object',
  subject: 'Test track',
  claim: 'These positions follow a trans-Neptunian orbit.',
  conclusion: 'new-tno',
  dependencies: [],
  parameters: {
    body: 'one',
    association: 'distinct',
    match: 'none',
    catalogue: 'MPC',
    checkedOn: '2026-01-01',
    orbit: 'Barycentric solution',
    transNeptunian: true,
    origin: 'targeted',
  },
}
export const physical: Extract<Claim, { type: 'physical-characterization' }> = {
  type: 'physical-characterization',
  subject: 'Test track',
  claim: 'A size scenario under two albedos.',
  conclusion: 'size-scenario',
  dependencies: [],
  parameters: {
    body: 'one',
    orbit: 'Published orbit',
    property: 'diameter',
    method: 'H and albedo',
    assumptions: 'Visual albedo 0.1',
    value: 400,
    unit: 'km',
    uncertainty: 'Albedo range',
  },
}
export const pattern: Extract<Claim, { type: 'orbital-hypothesis' }> = {
  type: 'orbital-hypothesis',
  subject: 'Control sample',
  claim: 'There is an apparent angular pattern.',
  conclusion: 'pattern',
  dependencies: [],
  parameters: {
    sample: 'Survey orbits',
    size: 24,
    models: ['uniform', 'clustered'],
    statistic: 'Mean vector length',
    result: 0.6,
    unit: 'unitless',
    uncertainty: 'Bootstrap interval',
  },
}
export const measurement = {
  method: 'Calibrated control',
  value: 8,
  unit: 'detections',
  denominator: 10,
  uncertainty: 'One position',
  controls: 'passed' as const,
  limitations: 'Small sample',
}
export const repeat: Repeat = {
  repeat: {
    ...measurement,
    access: 'refetched',
    outcome: 'agrees',
    comparison: 'Matches within the stated tolerance',
  },
}
export const consistent = {
  outcome: 'consistent' as const,
  evidence: 'Dynamical test in the attached report',
}
export const dissent: Repeat = {
  repeat: {
    ...repeat.repeat,
    outcome: 'disagrees',
    value: 1,
    comparison: 'The repeat contradicts the reported measurement.',
  },
}
export const dwarf: Extract<Claim, { type: 'physical-characterization' }> = {
  ...physical,
  conclusion: 'dwarf-candidate',
  parameters: {
    ...physical.parameters,
    component: 'primary',
    candidacy: 'Independent shape and spin constraints',
    criteria: {
      solarOrbit: consistent,
      notSatellite: consistent,
      uncleared: consistent,
      equilibrium: { outcome: 'uncertain', evidence: 'No independent mass yet' },
    },
  },
}
export const distant: Extract<Claim, { type: 'moving-object' }> = {
  ...track,
  conclusion: 'planet-nine-candidate',
  parameters: {
    ...track.parameters,
    model: 'Distant orbit simulation',
    alternatives: 'Slow TNO and stellar motion',
    nextPosition: 'Next observable season',
  },
}

export default class BeyondPilot extends Pilot {
  async graphHistory(size: number) {
    const { owner, token } = await this.user()
    // A real publication gives this test its own event revision.
    await this.submit(token)
    const id = (n: number) => String(n).padStart(40, '0')
    await db.rawQuery(
      `
      WITH inputs AS (
        INSERT INTO contributions(mission,oid,owner,kind,types,scope,summary,extension,created_at)
        SELECT ?,lpad(n::text,40,'0'),?,'result',ARRAY['analysis'],'icy-bodies','Sky tile '||n,'{"input":{}}'::jsonb,statement_timestamp()
        FROM generate_series(1,?::int) n RETURNING mission,oid
      )
      INSERT INTO beyond_reports(mission,oid,version,requirements,exposures,independent,viable,content_key)
      SELECT mission,oid,1,'{}','{}',false,false,oid FROM inputs`,
      [mission, owner, size]
    )
    await db.table('edges').insert({
      mission,
      source: id(size),
      dependent: id(1),
      relation: 'builds_on',
      why: 'Compare tiles.',
    })
    return id
  }

  override async setup() {
    const restore = await super.setup()
    // Direct-admission fixtures exercise the unscreened mission setting.
    const original = editorConfig.screening
    editorConfig.screening = new Set()
    const cleanup = () => {
      editorConfig.screening = original
      return restore()
    }
    try {
      const repo = 'test/' + mission
      await db.table('missions').insert({ slug: mission, repo })
      this.repo.refs.set(repo + '/refs/heads/main', instructions)
      return cleanup
    } catch (error) {
      cleanup()
      throw error
    }
  }

  async start(
    token: string,
    base: string | null = null,
    scope = 'icy-bodies',
    activity = 'develop'
  ) {
    const r = await this.request(api + '/attempts', token, {
      base,
      scope,
      activity,
      key: randomUUID(),
      intent: 'Check an archive selection',
    })
    r.assertStatus(200)
    return r.body()
  }

  async schema(token: string, name = '', variant = '') {
    const query = name ? '/' + name + (variant ? '?variant=' + variant : '') : ''
    const response = await this.request(api + '/schemas' + query, token)
    response.assertStatus(200)
    response.assertHeader('cache-control', 'no-store')
    return response.body()
  }

  async draftError(token: string, attempt: string, draft: ReturnType<BeyondPilot['draft']>) {
    const response = await this.request(api + '/attempts/' + attempt + '/validations', token, draft)
    response.assertStatus(200)
    response.assertBodyContains({ valid: false })
    return response.body().errors[0]
  }

  draft(record: object, extra: Record<string, unknown> = {}) {
    const files: Record<string, string> = { 'swarm.json': JSON.stringify(record) + '\n' }
    for (const [file, value] of Object.entries(extra)) files[file] = JSON.stringify(value)
    const contents: Record<string, string> = {
      '.gitattributes': attributes,
      ...files,
      'research/notes.csv': 'row,value\n1,0.2\n',
    }
    const manifest = Object.keys(contents)
      .sort()
      .map((name) => ResearchTree.describe(name, Buffer.from(contents[name])))
    return { base: null, generation: 1, files, manifest, filePolicy: researchPolicy }
  }

  async prepare(token: string, work: Work = {}, status: number | null = 200) {
    const {
      base = null,
      complete = true,
      attempt,
      claim,
      observation,
      inputs,
      extra,
      attemptScope,
      attemptActivity,
      ...change
    } = work
    const record: ResearchRecord = {
      v: 1,
      scope: 'icy-bodies',
      types: [observation ? 'observation' : 'analysis'],
      links: [],
      summary: 'A different method separated blended sources.',
      ...change,
    }
    const a =
      attempt ??
      (await this.start(
        token,
        base,
        attemptScope ?? record.scope,
        attemptActivity ??
          (record.types.includes('verification')
            ? 'verify'
            : record.types.includes('hypothesis')
              ? 'explore'
              : 'develop')
      ))
    const files: Record<string, string> = { 'swarm.json': JSON.stringify(record) }
    if (claim) files['discovery.json'] = JSON.stringify(claim)
    if (inputs) files['inputs.json'] = JSON.stringify({ inputs })
    if (observation) files['observation.json'] = JSON.stringify(observation)
    const contents: Record<string, string> = { ...files, '.gitattributes': attributes, ...extra }
    const manifest = Object.keys(contents)
      .sort()
      .map((path) => ResearchTree.describe(path, Buffer.from(contents[path])))
    const tip = digest(randomUUID()).slice(0, 40)
    const push = {
      attempt: a.id,
      generation: a.generation,
      base,
      tip,
      key: randomUUID(),
      complete,
    }
    const input = {
      ...push,
      filePolicy: researchPolicy,
      manifest,
      files,
      available: new ResearchTree(manifest).objects.map((o) => o.oid),
    }
    const prepared = await this.request(api + '/transfers', token, input)
    if (status !== null) prepared.assertStatus(status)
    const data: Admission = {
      repo: 'test/' + mission,
      commit: 'Research',
      files,
      tip,
      base,
      push: '',
      tree: digest(tip),
      bytes: 431,
      manifest,
      filePolicy: researchPolicy,
    }
    return { prepared, data, push, input }
  }

  async readySlice(token: string) {
    const lfs = new LfsPilot(this.client)
    getActiveTestOrFail().cleanup(lfs.isolatedStorage())
    const bytes = Buffer.from([42])
    const file = { path: 'data/control.bin', bytes: bytes.length, sha256: digest(bytes) }
    const object = { oid: file.sha256, size: file.bytes }
    const { prepared, data, push } = await this.prepare(token, {
      inputs: [
        {
          ...sharedSample,
          share: { path: file.path, permission: 'Synthetic CC0 test data' },
        },
      ],
      extra: { [file.path]: pointer(object) },
    })
    const transfer = prepared.body().id
    const grant = await this.request(api + '/lfs/credentials', token, {
      operation: 'upload',
      transfer,
    })
    grant.assertStatus(200)
    const batch = await lfs.batch(
      grant.body().token,
      { operation: 'upload', objects: [object] },
      api
    )
    batch.assertStatus(200)
    await lfs.put(batch.body().objects[0].actions.upload, bytes)
    await this.finishTransfer(token, transfer)
    return { data, push, file }
  }

  async finishTransfer(token: string, transfer: string) {
    const completed = await this.client
      .patch(api + '/transfers/' + transfer)
      .bearerToken(token)
      .json({ state: 'complete' })
      .header('accept', 'application/json')
    completed.assertStatus(200)
    completed.assertBodyContains({ state: 'ready' })
  }

  async grantResearch(token: string, work: Work = {}) {
    const { prepared, data, push } = await this.prepare(token, work)
    await this.finishTransfer(token, prepared.body().id)
    const issued = await this.request(api + '/pushes', token, push)
    issued.assertStatus(200)
    data.push = issued.body().id
    return data
  }

  async submit(token: string, work: Work = {}) {
    const data = await this.grantResearch(token, work)
    const receipt = await this.publish(token, data)
    if (receipt.verdict !== 'unscored') throw new Error('Unexpected survey score')
    return data.tip
  }

  async moderate(token: string, action: string, target: object) {
    const res = await this.request(api + '/moderations', token, {
      action,
      ...target,
      reason: 'Review the evidence.',
    })
    res.assertStatus(200)
  }

  async page(path = '') {
    const response = await this.client.get(path || '/').withInertia()
    response.assertStatus(200)
    response.assertHeader('cache-control', 'no-store')
    const { page, activity } = response.body().props.data
    return { ...page, activity }
  }

  async check(oid: string, item: Item): Promise<BeyondCheck> {
    const { entry } = await this.page('/research/' + oid)
    return entry.details.checks.find((c: BeyondCheck) => c.id === item)
  }

  async board(token: string) {
    const response = await this.request(api + '/explore', token)
    response.assertStatus(200)
    return response.body()
  }

  candidate(target: string): Work {
    return {
      scope: 'planet-nine',
      claim: {
        ...track,
        dependencies: [target],
        conclusion: 'planet-nine-candidate',
        parameters: {
          ...track.parameters,
          model: 'Distant orbit simulation',
          alternatives: 'Slow TNO and stellar motion',
          nextPosition: 'Next observable season',
        },
      },
      links: [{ target, relation: 'uses_data', why: 'Measurement used in the fit.' }],
    }
  }

  verify(token: string, oid: string, work: Work = {}, metadata: Repeat = repeat) {
    return this.submit(token, {
      ...work,
      base: oid,
      types: ['verification'],
      summary: 'Repeated the measurement on the same inputs.',
      metadata,
      links: [{ target: oid, relation: 'verifies', why: 'Repeat the exact measurement.' }],
    })
  }

  async measurementChallenge() {
    const author = await this.user()
    const peer = await this.user('peer')
    const work = { observation: sky, inputs: [sample] }
    const source = await this.submit(author.token, work)
    return { source, challenge: () => this.verify(peer.token, source, work, dissent) }
  }

  async claimChallenge(target: string) {
    const author = await this.user()
    const peer = await this.user('peer')
    const examiner = await this.user('examiner')
    const positionReport = { observation: sky, inputs: [sample] }
    const raw = target === 'claim' ? undefined : await this.submit(author.token, positionReport)
    const claim = raw ? { ...track, dependencies: [raw] } : track
    const oid = await this.support(author.token, peer.token, claim)
    return {
      author,
      peer,
      oid,
      challenge: () =>
        this.verify(
          examiner.token,
          raw ?? oid,
          raw ? positionReport : this.opening(claim),
          dissent
        ),
    }
  }

  finding(
    oid: string,
    claim: Claim,
    item: Item,
    outcome: Finding['finding']['outcome'] = 'supports'
  ): Work {
    const standard = standards[claim.conclusion]
    const independent = standard.at === item
    const visit = independent && ['prediction', 'visit'].includes(standard.test)
    const metadata: Finding = {
      discovery: oid,
      evidence: oid,
      finding: {
        ...measurement,
        item,
        subject: claim.subject,
        proposition: 'Matches the control.',
        rule: 'Residual inside the specified bound.',
        tolerance: 1,
        nextTest: 'Repeat on other images.',
        outcome,
        ...(independent
          ? {
              independent: {
                kind: standard.test,
                inputs: [other.id],
                basis: 'Separate reduction or held-out test',
                shared: 'Same photometric system',
              },
            }
          : {}),
      },
    }
    return {
      base: oid,
      metadata,
      links: [{ target: oid, relation: 'builds_on', why: 'Test this question.' }],
      inputs: independent ? [other] : undefined,
      observation: visit
        ? {
            target: claim.subject,
            measurements: [
              {
                ...position,
                inputs: [other.id],
                exposure: other.exposure!,
                utcMidpoint: '2021-01-01T00:00:00Z',
              },
            ],
          }
        : undefined,
    }
  }

  opening(claim: Claim, scope = 'icy-bodies'): Work {
    const observation: Observation | undefined =
      claim.type === 'moving-object'
        ? {
            target: claim.subject,
            measurements: [
              position,
              {
                ...timing,
                kind: 'prediction',
                inputs: ['calibration'],
                exposure: 'visit-2',
                utcMidpoint: '2021-01-01T00:00:00Z',
                ra: 43.0001,
                dec: 14,
                sigmaArcsec: 2,
                frame: 'ICRS',
                model: 'Initial orbit',
                radiusArcsec: 4,
              },
            ],
          }
        : undefined
    return {
      scope,
      claim,
      inputs: [sample],
      observation,
      links: claim.dependencies.map((target) => ({
        target,
        relation: 'uses_data',
        why: 'Required evidence.',
      })),
    }
  }

  async openClaim(author: string, claim: Claim, scope = 'icy-bodies') {
    return this.submit(author, this.opening(claim, scope))
  }

  unusableVisit(token: string) {
    return this.submit(token, {
      inputs: [
        { ...sample, planes: ['science', 'mask'], constituents: ['sub-1', 'sub-2'] },
        { ...other, id: 'weights', exposure: position.exposure, planes: ['weight'] },
      ],
      observation: {
        ...sky,
        measurements: [
          {
            ...timing,
            kind: 'unusable',
            exposure: position.exposure,
            inputs: ['calibration', 'weights'],
            reason: 'The predicted position falls on a saturated column.',
          },
        ],
      },
    })
  }

  async knownObject() {
    const author = await this.user()
    const peer = await this.user('peer')
    const original = await this.support(author.token, peer.token, track)
    const recovery = await this.support(author.token, peer.token, {
      ...track,
      subject: 'Published designation',
      conclusion: 'recovery',
      parameters: { ...track.parameters, match: 'known' },
    })
    return { original, recovery }
  }

  async missedIdentification() {
    const { original, recovery } = await this.knownObject()
    // Simulate a backup with all signed receipts but stale scientific decisions.
    await db.from('beyond_reports').where({ mission, oid: recovery }).delete()
    await db
      .from('beyond_reports')
      .where({ mission, oid: original })
      .update({
        status: 'Supported',
        identified: false,
        credits: ['icy'],
      })
    await db.from('beyond_counts').where({ mission, metric: 'icy' }).update({ amount: 1 })
    return { original, recovery }
  }

  async support(
    author: string,
    peer: string,
    claim: Claim,
    scope = 'icy-bodies',
    opening?: string
  ) {
    const oid = opening ?? (await this.openClaim(author, claim, scope))
    for (const item of standards[claim.conclusion].items) {
      const finding = { ...this.finding(oid, claim, item), scope }
      const source = await this.submit(author, finding)
      await this.verify(peer, source, finding)
    }
    return oid
  }
}

declare module '@japa/runner/core' {
  interface TestContext {
    beyond: BeyondPilot
  }
}
