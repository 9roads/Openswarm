import { digest } from '#lib/protocol'
import { editorPrompt } from '#missions/beyond-neptune/editor_prompt'
import { journalExamples } from '#missions/beyond-neptune/journal_examples'
import { getActiveTestOrFail } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { Secret } from '@adonisjs/core/helpers'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import type BeyondPilot from '#tests/helpers/beyond'
import { mission, api } from '#tests/helpers/beyond'
import type { EditorialTask, EditorScope } from '#types/editor'

export const invitation = 'editor-fixture-'.repeat(3)
export const screeningInvitation = 'screening-fixture-'.repeat(3)
export const reservations = api + '/editor/reservations'
export const headline = 'A new analysis puts the search method to the test'
export const subtitle =
  'A second look at the same images could reveal where the method misses faint objects.'
export const title = 'A check on the measurements'
export const description = 'Can a second analysis reproduce the result?'
export const skip = {
  cover: null,
  title: null,
  subtitle: null,
  items: [],
  highlights: [],
  retire: [],
}
export function edition() {
  return {
    ...skip,
    cover: journalExamples[1],
    title: headline,
    subtitle,
    items: [{ title, description }],
  }
}

export function fieldStory(field: string) {
  return {
    ...edition(),
    title: 'Searching the ' + field + ' field',
    subtitle: 'A new comparison of images in the ' + field + ' field.',
    items: [
      {
        title: 'A closer look at the ' + field + ' field',
        description: 'We compared faint points in the ' + field + ' images.',
      },
    ],
  }
}

// Simulate the CLI receipt without network access in the test suite.
export function readingFor(id: string) {
  return digest(id + '\n' + editorPrompt.journalReading)
}

export function journalSources(id: string, oids: string[]) {
  return { oids, reading: readingFor(id) }
}

export default class TestEditor {
  constructor(private pilot: BeyondPilot) {}
  prompts: string[] = []
  output: object = edition()
  beforeReturn?: () => Promise<void>
  private token?: Promise<string>
  private lease?: string
  private joined = false

  setup() {
    if (!app.inTest) throw new Error('Tests only')
    const original = { ...config }
    config.invites = new Map([
      [mission, { editorial: new Secret(invitation), screening: new Secret(screeningInvitation) }],
    ])
    return () => {
      Object.assign(config, original)
    }
  }

  async join(scope: EditorScope = 'editorial', body = {}) {
    // Rollback protects real editor history and unverified owners. Remove
    // disposable identities even when a filtered run ends with this test.
    if (!this.joined) {
      this.joined = true
      getActiveTestOrFail().cleanup(async () => {
        await db.rawQuery('TRUNCATE users,missions CASCADE')
      })
    }
    const secret = scope === 'screening' ? screeningInvitation : invitation
    const response = await this.pilot.request(api + '/editors', secret, body)
    response.assertBodyContains({ scope })
    response.assertStatus(201)
    response.assertHeader('cache-control', 'no-store')
    return response.body().token as string
  }

  async due() {
    await db
      .from('editor_state')
      .where({ mission })
      .update({ due_at: new Date(0) })
  }

  async inputs(id: string) {
    const rows = await db
      .from('editor_sources')
      .where({ mission, edition: id })
      .orderBy('ordinal')
      .select('oid')
    return rows.map((row) => row.oid)
  }

  async reserve(task: EditorialTask = 'journal') {
    const token = await (this.token ??= this.join())
    const job = await this.pilot.request(reservations, token, { task })
    job.assertStatus(201)
    const { id, input } = job.body()
    return { token, id, input, path: reservations + '/' + id }
  }

  sources?: string[]
  async run(task: EditorialTask = 'journal', expected = 201) {
    const token = await (this.token ??= this.join())
    const response = await this.pilot.request(reservations, token, { task })
    if ([204, 409].includes(response.status())) return response
    response.assertStatus(expected)
    if (expected !== 201) return response
    const { id, input } = response.body()
    this.lease = id
    // This test editor chooses all new eligible reports unless a test specifies a selection.
    const path = reservations + '/' + id
    const reports: string[] = []
    const collect = async (before?: string): Promise<void> => {
      const page = await this.pilot.request(
        path + '/research?view=changes' + (before ? '&before=' + before : ''),
        token
      )
      page.assertStatus(200)
      reports.push(...page.body().reports.map((r: { oid: string }) => r.oid))
      if (page.body().next) await collect(page.body().next)
    }
    await collect()
    const oids = this.sources ?? reports.reverse().slice(0, 27)
    this.sources = undefined
    if (!oids.length)
      return this.pilot.request(
        path + '/submissions',
        token,
        task === 'journal' ? { ...skip, reading: readingFor(id) } : skip
      )
    const chosen = await this.pilot.request(
      path + '/sources',
      token,
      task === 'journal' ? journalSources(id, oids) : { oids }
    )
    chosen.assertStatus(200)
    this.prompts.push(JSON.stringify({ ...input, ...chosen.body() }))
    await this.beforeReturn?.()
    return this.submit(token, id)
  }

  async retry() {
    return this.submit(await this.token!, this.lease!)
  }

  private async submit(token: string, id: string) {
    const response = await this.pilot.request(
      reservations + '/' + id + '/submissions',
      token,
      this.output
    )
    if (![409, 422].includes(response.status())) response.assertStatus(200)
    return response
  }
}

declare module '@japa/runner/core' {
  interface TestContext {
    editor: TestEditor
  }
}
