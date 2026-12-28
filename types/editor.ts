import type { Secret } from '@adonisjs/core/helpers'
import type EditorDrawing from '../app/editorial/editor_drawing.js'
import type { tasks } from '../app/values/editorial.js'
import type { Edition } from '#validators/edition'
import type { Trx } from '#types/swarm'

export type DrawingLimits = typeof EditorDrawing.cardLimits | typeof EditorDrawing.coverLimits
export type DrawingBudget = DrawingLimits & { left: number }

export type EditorScope = 'screening' | 'editorial'
export type EditorialMission = {
  slug: string
  screening: boolean
  invites: Record<EditorScope, Secret<string> | undefined>
}
export type Fact = {
  oid: string
  scope: string
  types: string[]
  summary: string
  status: string | null
  fingerprint: string
  state: string
  details: Record<string, unknown>
  measurement: string | null
}
export type EditorialBrief = {
  prompt: {
    version: Record<EditorialTask, number>
    journalReading: string
    instructions: Record<EditorialTask, string>
  }
  eligibility: string
  check: (text: string, sources: Fact[]) => void
  facts: (mission: string, oids: string[], trx: Trx) => Promise<Fact[]>
  context: (mission: string, trx: Trx) => Promise<Record<string, unknown>>
}
export type PublicEdition = {
  id: string
  published: string
  drawing: NonNullable<Edition['drawing']>
  title: string
  subtitle: string
  items: { title: string; description: string }[]
}
export type StoredEdition = Omit<PublicEdition, 'published' | 'items'> & {
  published_at: Date
  sources: { oid: string; fingerprint: string }[]
}
export type EditorialTask = (typeof tasks)[number]
export type EditorialPass = {
  task: EditorialTask
  expiresAt: Date
  id: string
  first: string
  through: string
}
export type Highlight = Omit<Edition['highlights'][number], 'sources'> & { sources: Fact[] }
