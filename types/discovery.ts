import type { ResearchActivity, ResearchPolicy } from '#types/protocol'
import type Mission from '#models/mission'

export type Summary = {
  reason?: string
  oid: string
  kind: string
  scope: string
  summary: string
  hypothesis: string | null
  owner: string | null
  created: string
  outcome: string | null
  measured: number | null
  disputed: boolean
  needsReview: boolean
  replicated: number
}
export type Link = { oid: string; relation: string; why: string }
export type EvidenceFile = {
  path: string
  storage: 'git' | 'lfs'
  bytes: number
  sha256: string
  blob: string
  command: string
}
export type Details = Summary & {
  discovery?: DiscoveryReview
  files?: EvidenceFile[]
  checkout?: string
  nextFiles?: number | null
  metadata?: Record<string, unknown>
  research?: {
    branch: string | null
    tests: number
    checks: number
    active: { branch: string; researchers: number }[]
    more: boolean
    truncated: boolean
  }
  reports: { confirmed: number; partial: number; failed: number }
  parent: string | null
  links: Link[]
  backlinks: Link[]
  next: number | null
  nextLinks: number | null
  digests: Record<string, string>
  claimedScore: number | null
  evidence: {
    object?: string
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
export type Activity = {
  activity: ResearchActivity
  branch: string | null
  base: string
  scope: string
  progress: string | null
  id: string
  intent: string
  hypothesis: string | null
  owner: string
  tip: string
  expires: string
}
export type ResearchProgress = {
  objectives?: import('#types/beyond_neptune').BeyondTotals
  partial?: boolean
  confirmed: number | null
  candidates: number | null
  objects: {
    id: string
    scopes: string[]
    field: string
    source: string
    verification: string | null
  }[]
}
export type ExplorationHistory = {
  empty: boolean
  starts: string[]
  branches: number
  graph: Record<string, { hypothesis: boolean; parents: string[] }>
  alternatives: Record<string, string[]>
  backlog: { age: number; untested: number; firstTests: number }[]
}
export type DiscoveryReview = {
  source: string
  type: string
  conclusion: string
  version: number
  status: string
  required: string[]
  supported: string[]
  awaitingRepeat: string[]
  contested: string[]
  refuted: string[]
  dissent: boolean
  independentTest: boolean
  blocked: boolean
}
export type OpenChecks = {
  type?: string
  conclusion?: string
  version?: number
  status?: string
  awaitingRepeat?: string[]
  observationCount: number
  source: string
  scope: string
  field: string
  open: string[]
  supported: string[]
  disputed: string[]
  pending?: { finding: string; objection: string; scope: string }
}
export type Checklist = {
  nextChecks?: string | null
  openChecks: OpenChecks[]
  rechecks: {
    discovery: string
    check: string
    status: 'corroborated'
    supporters: number
    observationCount: number
  }[]
}
export type ResearchBoard = ResearchPolicy &
  Partial<Checklist> & {
    progress: ResearchProgress
    exploration: {
      probability: number | null
      baseProbability: number | null
      untestedWeight: number
      firstTestWeight: number
      sample: number
      branches: number
      concentration: number | null
    }
  }
export type Board = {
  research: ResearchBoard
  policy: 'research'
  items: Summary[]
  next: number | null
  active: Activity[]
  cursor: string
}

export type MissionPage = {
  board: Pick<Board, 'items' | 'next' | 'active' | 'cursor'> & {
    exploration: ResearchBoard['exploration']
  }
  selection: Details | null
  query: string
  links: number
  backlinks: number
  files: number
  offset: number
  seed: string
  slug: Mission['slug']
}
