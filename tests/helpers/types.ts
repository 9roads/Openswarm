import type { ResearchRecord } from '#lib/protocol'
import type { ResearchActivity } from '#types/protocol'

export type ResearchChange = Partial<ResearchRecord> & { activity?: ResearchActivity }
