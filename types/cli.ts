import type { ExplorationDecision, ResearchActivity } from './protocol.js'

export type Attempt = {
  activity: ResearchActivity
  branch?: string | null
  decision?: ExplorationDecision | null
  id: string
  base: string
  generation: number
  scope: string
  hypothesis?: string | null
  expiresAt: string
  replayed?: boolean
  outcome: string
}
export type AttemptState = Attempt & {
  screening?: boolean
  closing?: boolean
  pending?: {
    key: string
    tip: string
    complete: boolean
    hypothesis?: string
    transfer?: string
    id?: string
  }
}
export type Connection = { api: string; slug: string; url: string; seed: string }

export type TransferStatus = {
  id: string
  state: 'uploading' | 'verifying' | 'ready'
  missing: string[]
}
export type Session = { id: string; url: string; offset?: number; uploaded?: boolean }

export type WorkspaceRecord = Connection & {
  root: string
  repository: string
  attempt?: string
  metadata?: string
  handoff?: string
}
