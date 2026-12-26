import type { options } from '../cli/arguments.js'
import type { ExplorationDecision, FilePolicy, ResearchActivity, ResearchFile } from './protocol.js'

export type Attempt = {
  activity: ResearchActivity
  branch?: string | null
  decision?: ExplorationDecision | null
  id: string
  base: string | null
  generation: number
  scope: string
  hypothesis?: string | null
  expiresAt: string
  progress?: string | null
  replayed?: boolean
  outcome: string
}
export type AttemptState = Attempt & {
  workspace: string
  agent: string
  ready?: boolean
  last?: Receipt
  screening?: boolean
  screenedParents?: Record<string, Pick<Attempt, 'branch' | 'hypothesis'>>
  closing?: boolean
  pending?: {
    key: string
    requesting?: boolean
    refusal?: string
    base: string | null
    generation: number
    attempt: string
    tip: string
    complete: boolean
    hypothesis?: string
    transfer?: string
    reservation?: {
      attempt: string
      generation: number
      key: string
      base: string | null
      tip: string
      manifest: ResearchFile[]
      filePolicy: FilePolicy
      files: Record<string, string>
      available: string[]
    }
    id?: string
  }
}

export type TransferStatus = {
  id: string
  state: 'uploading' | 'verifying' | 'ready'
  missing: string[]
}
export type Session = { id: string; url: string; offset?: number; uploaded?: boolean }

export type WorkspaceRecord = {
  api: string
  slug: string
  url: string
  id: string
  owner: string
  policy: string
  name: string
  joined: boolean
}

export type VmLimits = {
  cpus: number
  memoryMiB: number
  diskGiB: number
  idleSeconds: number
  lifetimeSeconds: number
  commandSeconds: number
}

export type VmRecord = {
  id?: string
  image: string
  limits: VmLimits
  changes?: VmLimits
  manualStop: boolean
  run?: string
  startedAt?: number
  provisioned?: boolean
  prepared?: boolean
  helpers?: string
  tools?: { python: string; uv: string; git: string; lfs: string; rg: string }
}

export type Operation = {
  id: string
  target: string
  command: string
  pid: number
  startedAt: string
}

export type Receipt = {
  id: string
  state: string
  oid: string
  completion?: string
  screeningSkipped?: boolean
  retry?: string
  error?: string
}

export type Flags = {
  [K in keyof typeof options]?: (typeof options)[K]['type'] extends 'string' ? string : boolean
}
export type Invocation = { command: string; args: string[]; flags: Flags }
