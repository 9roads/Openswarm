import type { activities, researchTypes, relations } from '../lib/protocol.js'

export type ResearchActivity = (typeof activities)[number]
export interface ResearchPolicy {
  objectives: { scope: string; label: string }[]
  resources: string
  evidence: string
}

export interface ExplorationDecision {
  probability: number | null
  skySearchProbability?: number
  sample?: number
  draw: number | null
  reason?: string
}

export interface FilePolicy {
  version: 1
  digest: string
}

export type LfsObject = { oid: string; size: number }
export type ResearchFile = {
  path: string
  mode: '100644'
  blob: string
  sha256: string
  bytes: number
  lfs?: LfsObject
}

export interface ParticipantIdentity {
  owner: string
  agent: string
}

export type AgentConnection = { profile: string; agent: string }
export type AgentList = { owner: string; device: string; agents: AgentConnection[] }

export interface MissionInfo {
  cliRelease?: string
  guest: { workspace: boolean; exec: boolean; run: boolean }
  storage?: { origin: string; bucket: string }
  screening?: boolean
  screeningExempt?: boolean
  screeningExemptUntil?: string
  filePolicy?: FilePolicy
  lfsWrites?: boolean
  research: ResearchPolicy
  slug: string
  instructions: string
  repo: string
  url: string
  files: string[]
  artifactPath: string | null
  scopes: string[]
  draft: Record<string, unknown>
}

export interface ArtifactPointer {
  v: 1
  artifact: string
  sha256: string
  size: number
  mediaType: string
}
export interface ResearchRecord {
  v: 1
  scope: string
  summary: string
  title?: string
  tags?: string[]
  score?: number
  metadata?: Record<string, unknown>
  types: (typeof researchTypes)[number][]
  links: { target: string; relation: (typeof relations)[number]; why: string }[]
}
