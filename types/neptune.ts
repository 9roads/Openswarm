import type { Activity, OpenChecks } from '#types/discovery'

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

export type CatalogueMatch = {
  oid: string
  object_id: string
  field: string | null
  source: string | null
  eligible: boolean
  fullReports: boolean
  fullObservations: boolean
}

export type Measurement = {
  product: string
  kind: 'detection' | 'prediction' | 'upper-limit' | 'unusable'
  ra: number
  dec: number
  sigma: number
  flux?: number
  fluxError?: number
}
export type Observation = { field: string; measurements: Measurement[] }
export type Body = Observation & {
  id: string
  scopes: string[]
  family: 'bright' | 'intermittent' | 'faint' | 'slow'
}

export type Exposure = {
  product: string
  exposure: string
  detector: string
  reduction: string
  name: string
  band: string
  seconds: number
  mjd: number
  start: number
  timeScale: string
  offset: number[]
  science: number
  mask?: number
  weight?: number
  usable: number
  valid: string
  centre: number[]
  inverse: number[][]
}
export type SkyField = {
  id: string
  size: number
  archive: 'DECam' | 'PS1'
  bytes: number
  frames: Exposure[]
  lead: Measurement[] | null
  sha256: string
  preview: string
}
export type Preview = { pixels: string; sources: number[][] }
export type ArchiveIndex = {
  fields: Record<string, SkyField>
  catalogue: Body[]
}
export type Marker = { product: string; x: number; y: number }
export type Sweep = {
  fields: string[]
  oid: string
  owner: string
  method: string
}

export type ConfirmedTrack = {
  id: string
  verification: string
  field: string
  positions: Marker[]
}

export type SkyDirectory = {
  tracks: ConfirmedTrack[]
  dataset: string
  fields: string[]
  leads: string[]
  training: string[]
  answers: (Observation & { family: Body['family']; positions: Marker[] })[]
  inventory: {
    id: string
    archive: string
    listed: number
    usable: number
    exposures: string[]
    centre: number[]
    start: number
    end: number
  }[]
  reports: Sweep[]
  partial: boolean
}

export type CheckName = (typeof import('#missions/neptune/neptune_validator').checks)[number]
export type CheckSummary = {
  check: CheckName
  status: 'open' | 'supported' | 'corroborated' | 'disputed'
  reports: number
  supporters: number
  challenges: number
}
export type Finding = {
  observation: string
  oid: string
  owner: string
  created: string
  check: CheckName
  outcome: 'supports' | 'challenges' | 'inconclusive'
  method: string
  measurement: string
  excluded: boolean
  objection: {
    oid: string
    resolution: string | null
    decision: 'upheld' | 'rejected' | 'inconclusive' | null
    challenged: boolean
  } | null
  flagged: boolean
  current: boolean
}
export type Candidate = {
  observationCount: number
  source: string
  field: string
  scope: string
  owner: string
  review: boolean
  ready: boolean
  checks: CheckSummary[]
}
type DiscoveryObservation = Pick<Candidate, 'source' | 'field' | 'scope' | 'owner' | 'review'> & {
  why: string | null
}
export type CandidateDetail = Candidate & {
  observations: DiscoveryObservation[]
  nextObservations: number | null
  history: Finding[]
  next: number | null
}

type CheckTotals = {
  question: CheckName
  reports: number
  supporters: number
  challenges: number
  methods: number
  status: CheckSummary['status']
  pending: NonNullable<OpenChecks['pending']> | null
}
export type CandidateRow = Omit<Candidate, 'checks' | 'ready'> & {
  observations: DiscoveryObservation[]
  recheck?: boolean
  totals: CheckTotals[]
  history: Finding[]
}
