import type { Claim, Input, Item, Observation } from '#types/beyond_neptune'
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

export type BeyondCheck = {
  id: Item
  status: string
  answer: string | null
  missing: string | null
  outcome: null | {
    oid: string
    handle: string
    others: string | null
    position: null | { separation: { raw: number }; radius: { raw: number }; inside: boolean }
    repeats: { handle: string; said: string }[]
  }
}
