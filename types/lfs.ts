import type { Actor, Artifact } from '#types/swarm'
import type { FilePolicy, ResearchFile } from '#types/protocol'

export type Transfer = Actor & {
  mission: string
  id: string
  attempt: string
  generation: number
  pending_base?: string | null
  base: string | null
  oid: string
  request_key: string
  fingerprint: string
  policy: FilePolicy
  manifest: ResearchFile[]
  completed_at: Date | null
  expires_at: Date
}

export type ReservedObject = Artifact & { source: string | null }
export type LfsCredential = Actor & {
  mission: string
  token: number
} & ({ operation: 'upload'; transfer: string } | { operation: 'download' })
export type StorageAction = {
  href: string
  expires_in: number
  header?: Record<string, string>
}
export type StoredFile = {
  path: string
  blob: string
  sha256: string
  bytes: number
  source: string | null
  lfs_oid: string | null
  lfs_size: string | null
  artifact: string | null
  generation: string | null
  provenance: boolean
  stored: Artifact | null
}
