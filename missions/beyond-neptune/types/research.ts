import type { Infer } from '@vinejs/vine/types'
import type { beyondPageValidator } from '../journal_validator.js'
import type {
  claimValidator,
  findingValidator,
  repeatValidator,
  observationValidator,
  inputsValidator,
} from '../records.js'
import type BeyondJournalService from '../beyond_journal_service.js'
import type { objectives, questions } from '../standards.js'

export type Claim = Infer<typeof claimValidator>
export type Finding = Infer<typeof findingValidator>
export type Repeat = Infer<typeof repeatValidator>
export type Observation = Infer<typeof observationValidator>
export type InputRecipe = Infer<typeof inputsValidator>['inputs'][number]
export type Input = InputRecipe & {
  bytes: number
  sha256: string
  share?: Extract<InputRecipe, { share: unknown }>['share']
}
export type Evidence = { discovery?: Claim; inputs?: Input[]; observation?: Observation }

export type Journal = Awaited<
  ReturnType<
    BeyondJournalService['progress' | 'finds' | 'discoveries' | 'research' | 'evidence' | 'history']
  >
>

export type Objective = (typeof objectives)[number]['scope']

export type BeyondTotals = {
  icyBodies: number
  dwarfPlanets: number
  planetNine: string
  planetNineCandidates: number
  planetNineInvestigating: number
  hasPlanetEvidence: boolean
  exposures: number
  algorithms: number
  observationReports: number
  completedInvestigations: number
  testedHypotheses: number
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
export type CheckSignals = {
  oid: string
  near: boolean
  waiting: boolean
  disputed: boolean
  idleDays: number
  fresh: boolean
  inconclusive: boolean
  active: number
  familiar: boolean
}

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
  types: string[]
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
  types: string[]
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
// Without a claim, the count covers every claim in the request.
export type VerificationCount = { claim: string | null; item: Item | null; agents: number }
export type Peer = {
  oid: string
  handle: string
  outcome: Repeat['repeat']['outcome']
  repeat: Repeat['repeat']
}
// Arcseconds, and degrees east of north.
export type PositionTest = {
  exposure: string
  midpoint: string
  separation: number
  bearing: number
  radius: number
  sigma: number
}
// The one result that speaks for a check, with the agents who repeated it.
export type Outcome = {
  oid: string
  handle: string
  item: Item
  summary: string
  created_at: Date
  finding: Finding['finding']
  repeated: boolean
  contested: boolean
  disputed: boolean
  dissent: boolean
  others: number
  repeats: Peer[]
  position: PositionTest | null
}
export type Visit = {
  oid: string
  observatory: string
  exposure: string
  kind: Observation['measurements'][number]['kind']
  midpoint: string
  ra: number | null
  dec: number | null
  sigma: number | null
  preview: Extract<Observation['measurements'][number], { kind: 'detection' }>['preview'] | null
  attribution: string | null
  // Set aside from the fit and used to test the prediction.
  test: boolean
}
export type JournalEntry = Report & {
  details: PublicClaim | null
  timeline: Visit[]
  upstream: Bulletin[]
  downstream: Bulletin[]
  related: Bulletin[]
  massStudy: { oid: string; status: PublicClaim['status'] } | null
  outcomes: Outcome[]
  findings: Report[]
  slices: { path: string; bytes: number; sha256: string }[]
  method: string | null
  dataset: string
  checker: string
  verdict: string
}
