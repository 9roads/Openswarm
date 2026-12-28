import type { Claim, InputRecipe, Item, Observation } from '#missions/beyond-neptune/types/research'
import type { ResearchRecord } from '#lib/protocol'
import type { ResearchActivity } from '#types/protocol'

export type ResearchChange = Partial<ResearchRecord> & { activity?: ResearchActivity }

export type BeyondWork = Partial<ResearchRecord> & {
  complete?: boolean
  attempt?: { id: string; generation: number }
  attemptActivity?: ResearchActivity
  attemptScope?: string
  base?: string
  claim?: Claim
  inputs?: InputRecipe[]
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
