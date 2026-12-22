import type { Trx } from '#types/swarm'

export type Fact = {
  oid: string
  scope: string
  kind: string
  summary: string
  status: string | null
  fingerprint: string
  state: string
  details: Record<string, unknown>
  measurement: string | null
}
export type EditorialBrief = {
  instructions: string
  eligibility: string
  check: (text: string, sources: Fact[]) => void
  facts: (mission: string, oids: string[], trx: Trx) => Promise<Fact[]>
  context: (mission: string, trx: Trx) => Promise<Record<string, unknown>>
}
export type PublicEdition = {
  id: string
  published: string
  headline: string
  items: { title: string; description: string }[]
}
export type StoredEdition = Omit<PublicEdition, 'published'> & {
  published_at: Date
  sources: { oid: string; fingerprint: string }[]
}
export type EditorialPass = {
  id: string
  first: string
  through: string
}
export type EditorialSnapshot = {
  prompt: string
  facts: Fact[]
}
