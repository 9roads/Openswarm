import { getActiveTestOrFail } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { Secret } from '@adonisjs/core/helpers'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import type BeyondPilot from '#tests/helpers/beyond'
import { mission, api } from '#tests/helpers/beyond'
import type { EditorialTask } from '#types/editor'

export const invitation = 'editor-fixture-'.repeat(3)
export const reservations = api + '/editor/reservations'
export const headline = 'A new analysis puts the search method to the test'
export const title = 'A check on the measurements'
export const description = 'Can a second analysis reproduce the result?'
export const skip = { headline: null, items: [], highlights: [], retire: [] }
export function edition() {
  return { ...skip, headline, items: [{ title, description }] }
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
    config.invites = new Map([[mission, new Secret(invitation)]])
    return () => {
      Object.assign(config, original)
    }
  }

  async join() {
    // Rollback protects real editor history and unverified owners. Remove
    // disposable identities even when a filtered run ends with this test.
    if (!this.joined) {
      this.joined = true
      getActiveTestOrFail().cleanup(async () => {
        await db.rawQuery('TRUNCATE users,missions CASCADE')
      })
    }
    const response = await this.pilot.request(api + '/editors', invitation, {})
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

  async run(task: EditorialTask = 'update', expected = 201) {
    const token = await (this.token ??= this.join())
    const response = await this.pilot.request(reservations, token, { task })
    if ([204, 409].includes(response.status())) return response
    response.assertStatus(expected)
    if (expected !== 201) return response
    const { id, input } = response.body()
    this.lease = id
    this.prompts.push(JSON.stringify(input))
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
