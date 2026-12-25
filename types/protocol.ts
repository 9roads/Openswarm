import type { activities, kinds, relations } from '../lib/protocol.js'

export type ResearchActivity = (typeof activities)[number]
export interface ResearchPolicy {
  objectives: { scope: string; label: string }[]
  resources: string
  evidence: string
  adaptive: boolean
}

export interface ExplorationDecision {
  probability: number | null
  sample: number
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

export interface MissionInfo {
  sandbox?: boolean
  screening?: boolean
  filePolicy?: FilePolicy
  lfsWrites?: boolean
  research: ResearchPolicy
  slug: string
  seed: string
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
  kind: (typeof kinds)[number]
  links: { target: string; relation: (typeof relations)[number]; why: string }[]
}
