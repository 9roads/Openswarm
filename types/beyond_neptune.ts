import type { Infer } from '@vinejs/vine/types'
import type { beyondPageValidator } from '#validators/beyond_journal'
import type {
  claimValidator,
  findingValidator,
  repeatValidator,
  observationValidator,
  inputsValidator,
} from '#missions/beyond-neptune/records'
import type BeyondJournalService from '#missions/beyond-neptune/beyond_journal_service'
import type { questions } from '#missions/beyond-neptune/standards'

export type Claim = Infer<typeof claimValidator>
export type Finding = Infer<typeof findingValidator>
export type Repeat = Infer<typeof repeatValidator>
export type Observation = Infer<typeof observationValidator>
export type Input = Infer<typeof inputsValidator>['inputs'][number]
export type Evidence = { discovery?: Claim; inputs?: Input[]; observation?: Observation }

export type Journal = Awaited<
  ReturnType<BeyondJournalService['progress' | 'discoveries' | 'research' | 'evidence' | 'history']>
>

export type BeyondTotals = {
  icyBodies: number
  dwarfPlanets: number
  planetNine: string
  planetNineCandidates: number
  planetNineInvestigating: number
  hasPlanetEvidence: boolean
  exposures: number
  nights: number
  spanDays: number
  ruledOut: number
  hypotheses: number
  reproductions: number
  unresolved: number
  searchLimits: number
  orbitTests: number
}
export type Item = keyof typeof questions
export type PublicClaim = {
  oid: string
  claim: string
  statement?: string
  scope: string
  summary: string
  subject: string
  handle: string
  created_at: Date
  category: Claim['type']
  conclusion: Claim['conclusion']
  version: number
  status: 'Investigating' | 'Supported' | 'Disputed' | 'Refuted'
  conflicts: Item[]
  refuted: Item[]
  dissent: boolean
  waiting: Item[]
  passed: Item[]
  requirements: Item[]
  exposures: string[]
  viable: boolean
  disputed: boolean
  blocked: boolean
  independent_test: boolean
  body: string | null
  identified: boolean
  identity: string | null
}
export type CatalogClaim = PublicClaim & { discovery: Claim }
export type Report = {
  oid: string
  created_at: Date
  kind: string
  scope: string
  summary: string
  handle: string
  disputed: boolean
  claim: string | null
  input: Evidence
  finding: Finding['finding'] | null
  repeat: Repeat['repeat'] | null
  repeated: boolean | null
  contested: boolean | null
  target: string | null
}

export type Bulletin = {
  oid: string
  scope: string
  kind: string
  handle: string
  summary: string
  disputed: boolean
  created_at: Date
  relation?: string
  why?: string
}
export type GraphReport = Bulletin & { subject: string | null; item: string | null }
export type GraphPage = {
  recent: GraphReport[]
  links: { source: string; dependent: string }[]
  revision: string
  moreReports: boolean
  earlier: { count: number; capped: boolean; dependents: string[] } | null
}

export type JournalFilter = Infer<typeof beyondPageValidator>
export type VerificationCount = { claim: string; item: Item | null; agents: number }
export type JournalEntry = Report & {
  verification: VerificationCount[]
  details: PublicClaim | null
  timeline: { oid: string; observatory: string; exposure: string; kind: string; midpoint: string }[]
  upstream: Bulletin[]
  downstream: Bulletin[]
  related: Bulletin[]
  massStudy: { oid: string; status: PublicClaim['status'] } | null
  assessments: CatalogClaim[]
  findings: Report[]
  slices: { path: string; bytes: number; sha256: string }[]
  method: string | null
  dataset: string
  checker: string
  verdict: string
}
