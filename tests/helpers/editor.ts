import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import config from '#config/editor'
import Mission from '#models/mission'
import EditorialService from '#services/editorial_service'
import EditorialProviderService from '#services/editorial_provider_service'
import type BeyondPilot from '#tests/helpers/beyond'
import { mission } from '#tests/helpers/beyond'

export const headline = 'A new analysis puts the search method to the test'
export const title = 'A check on the measurements'
export const description = 'Can a second analysis reproduce the result?'
export const skip = { headline: null, items: [] }
export function edition() {
  return { headline, items: [{ title, description }] }
}

export default class TestEditor extends EditorialProviderService {
  constructor(private pilot: BeyondPilot) {
    super()
  }

  prompts: string[] = []
  output: unknown = edition()
  beforeReturn?: () => Promise<void>
  rawResponse?: string
  tokens: number | undefined = 99
  protected override async request(_brief: string, prompt: string) {
    this.prompts.push(prompt)
    await this.beforeReturn?.()
    return {
      text: this.rawResponse ?? JSON.stringify(this.output),
      usageMetadata: this.tokens === undefined ? undefined : { totalTokenCount: this.tokens },
    }
  }

  setup() {
    if (!app.inTest) throw new Error('Tests only')
    const original = { ...config }
    Object.assign(config, { enabled: true, model: 'fake', dailyCalls: 4 })
    // Replace only the paid external model. Keep the signed scheduler, mission,
    // database leases, fact selection and editorial validation on their real paths.
    app.container.swap(EditorialProviderService, () => this)
    return () => {
      app.container.restore(EditorialProviderService)
      Object.assign(config, original)
    }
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

  async run() {
    const response = await this.pilot.internal('/internal/reconcile', {})
    response.assertStatus(200)
  }

  // The HTTP entry point has a fixed deadline. Exercise the low-time guard directly.
  async withDeadline(interval: number) {
    const m = await Mission.resolve({ slug: mission })
    await new EditorialService(this).scheduled(m, Date.now() + interval)
  }
}

declare module '@japa/runner/core' {
  interface TestContext {
    editor: TestEditor
  }
}
