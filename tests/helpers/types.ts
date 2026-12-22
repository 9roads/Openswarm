import type { Claim, Input, Observation } from '#types/beyond_neptune'
import type { ResearchRecord } from '#lib/protocol'
import type { ResearchActivity } from '#types/protocol'

export type ResearchChange = Partial<ResearchRecord> & { activity?: ResearchActivity }

export type BeyondWork = Partial<ResearchRecord> & {
  attemptScope?: string
  base?: string
  claim?: Claim
  inputs?: Input[]
  observation?: Observation
  extra?: Record<string, string>
}
