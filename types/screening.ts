import type { Actor } from './swarm.js'
import type { PushRequest } from '#validators/publication'

export type Snapshot = NonNullable<PushRequest['snapshot']>
export type Screening = Actor & {
  mission: string
  id: string
  generation: number
  attempt: string
  request_key: string
  base: string | null
  oid: string
  action: 'complete' | 'publish'
  state: 'pending' | 'approved' | 'published' | 'rejected' | 'blocked' | 'held' | 'expired'
  snapshot: Snapshot
  parent: string | null
  reason: string | null
  expires_at: Date
  retry_at: Date
  lease_until: Date
}
