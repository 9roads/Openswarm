import type { JSONDataTypes } from '@adonisjs/core/types/transformers'
import type { ResearchActivity, ResearchPolicy, ResearchRecord } from '#types/protocol'
import type Mission from '#models/mission'

export type Summary = {
  reason?: string
  oid: string
  types: string[]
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
  base: string | null
  scope: string
  progress: string | null
  id: string
  intent: string
  hypothesis: string | null
  owner: string
  tip: string | null
  expires: string
}
export type LiveActivity = {
  agents: number
  investigations: number
  exploring: number
  developing: number
  verifying: number
  scopes: { activity: Activity['activity']; scope: string | null; count: number }[] | null
  items:
    | (Pick<Activity, 'activity' | 'intent' | 'progress' | 'tip'> & {
        handle: string
        scope: string | null
        started: string
      })[]
    | null
}

export type ResearchProgress = Record<string, JSONDataTypes>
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
    exploration: { probability: number; skySearchProbability?: number }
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
  slug: Mission['slug']
}

export type ResearchEdge = {
  source: string
  dependent: string
  relation: 'base' | ResearchRecord['links'][number]['relation']
}
export type ResearchGap = 'untested' | 'conflicting' | 'inactive' | 'unverified'
export type SearchResult = Summary & { gaps?: ResearchGap[] }
export type GraphReport = Omit<Summary, 'reason' | 'hypothesis'> & {
  branch: string | null
}
export type GraphRow = GraphReport & {
  depth?: number
  edges: ResearchEdge[]
}
export type BranchHistory = {
  branch: string | null
  hypothesis: string | null
  counts: {
    reports: number
    tests: number
    failures: number
    corrections: number
    verifications: number
    disputed: number
  }
  active: Pick<Activity, 'id' | 'tip' | 'owner' | 'activity' | 'intent'>[]
  moreActive: boolean
  items: (GraphReport & { gaps: ResearchGap[] })[]
  next: number | null
}
export type Comparison = Summary & {
  branch: string | null
  inputs: Record<string, string> | null
  inputDigest: string | null
  checker: string | null
  dataset: string | null
  methodDigest: string | null
  method: string | null
  declaredOutcome: string | null
  difference: string | null
  test: string | null
  sources: string[]
  reviews: { oid: string; relation: 'refutes' | 'corrects' | 'verifies'; summary: string }[]
  moreReviews: boolean
}
