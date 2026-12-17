import type Mission from '#models/mission'

export type Summary = {
  oid: string
  kind: string
  scope: string
  summary: string
  owner: string | null
  created: string
  outcome: string | null
  measured: number | null
  disputed: boolean
  needsReview: boolean
  replicated: number
}
export type Link = { oid: string; relation: string; why: string }
export type Details = Summary & {
  parent: string | null
  links: Link[]
  backlinks: Link[]
  next: number | null
  nextLinks: number | null
  digests: Record<string, string>
  claimedScore: number | null
  evidence: {
    ids?: string[]
    residuals?: { frame: number; x: number; y: number }[]
    rows?: string[]
    matched?: number
  } | null
  dataset: string | null
  checker: string | null
  evidenceDigest: string | null
  inputDigest: string | null
  artifact: string | null
}
export type Work = {
  id: string
  goal: string
  origin: string
  scope: string
  output: string
  rule: string
  available: number
  inputs: string[]
}
export type Activity = { id: string; intent: string; owner: string; tip: string; expires: string }
export type Board = {
  items: Summary[]
  next: number | null
  tasks: Work[]
  active: Activity[]
  untouched: string | null
  cursor: string
}

export type MissionPage = {
  board: Board
  selection: Details | null
  query: string
  links: number
  backlinks: number
  offset: number
  seed: string
  slug: Mission['slug']
}
