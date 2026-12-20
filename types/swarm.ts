import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import type {
  FilePolicy,
  ResearchFile,
  ResearchPolicy,
  ExplorationDecision,
  ResearchActivity,
} from '#types/protocol'
import type { StoredFile, Transfer } from '#types/lfs'
import type { Checklist, ResearchProgress } from '#types/discovery'
import type Mission from '#models/mission'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ResearchRecord, ArtifactPointer } from '#lib/protocol'
export type Trx = TransactionClientContract
export interface Actor {
  owner: number
  agent: string
}
export interface Submission {
  filePolicy?: FilePolicy
  manifest?: ResearchFile[]
  proof?: Record<string, unknown>
  record: ResearchRecord
  input: Record<string, unknown>
  digests: Record<string, string>
  artifact?: ArtifactPointer
}
export interface Verdict {
  checker: string
  dataset: string
  outcome: 'passed' | 'failed' | 'unscored'
  measured: number | null
  parameters: Record<string, unknown>
  evidence: Record<string, unknown>
}
export interface Published extends Submission {
  mission: Mission
  oid: string
  owner: number
  verdict: Verdict
}
export interface Publication extends Actor {
  id: string
  mission: string
  request_key: string
  transfer: string | null
  fingerprint: string
  base: string
  oid: string
  ref: string
  attempt: string
  generation: number
  action: string
  state: 'requested' | 'admitted' | 'held' | 'published' | 'rejected'
  expires_at: Date
  submission: Submission | null
  tree: string | null
  error: string | null
  receipt: Record<string, unknown> | null
}
export interface Attempt extends Actor {
  activity: ResearchActivity | null
  decision: ExplorationDecision | null
  id: string
  base: string
  tip: string
  intent: string
  task: string | null
  generation: number
  outcome: string
  expires_at: Date
  created_at: Date
}
export interface MissionService {
  filePolicy?: FilePolicy
  research: ResearchPolicy
  // Metadata references inherit the visibility of their corresponding Git links.
  metadataLinks?: Record<string, string>
  checklist?(
    mission: string,
    pivot: string,
    offset: number,
    owner: number | undefined
  ): Promise<Checklist>
  progress?: {
    read(mission: string): Promise<ResearchProgress>
    refresh(mission: string): Promise<void>
    // Include restricted receipts in the index. Only read grants credit.
    index(contributions: Published[], trx: Trx): Promise<void>
  }
  proofPath?: string
  authorize?(
    submission: Submission,
    publication: Publication,
    trx: Trx,
    sources: { oid: string; owner: number | null; extension: { artifact?: ArtifactPointer } }[]
  ): Promise<void>
  files: string[]
  scopes: string[]
  draft: Record<string, unknown>
  artifactPath: string | null
  validate(record: ResearchRecord, files: Record<string, unknown>): Promise<Record<string, unknown>>
  verify(submission: Submission): Verdict
  resetProjection?(mission: string, trx: Trx): Promise<void>
  projection?(mission: string, trx: Trx): DatabaseQueryBuilderContract
  projectBatch?(contributions: Published[], trx: Trx): Promise<boolean | void>
  onPublished(contribution: Published, trx: Trx): Promise<void>
}
export interface Artifact {
  id: string
  mission: string
  owner: number
  staging: string
  upload_until: Date | null
  staging_generation: string | null
  error: string | null
  object_key: string
  sha256: string
  media_type: string
  size: string
  generation: string | null
  state: string
}

export interface RestoreRow extends Publication {
  receipt_time: string
  evaluation: (Verdict & { input_digest: string; evidence_digest: string; owner: number }) | null
  artifact: Artifact | null
  retained: boolean
  file_rows: StoredFile[]
  reservation: Transfer | null
}

export type IndexRecord = {
  grant: Publication
  contribution: Published
  visible: boolean
  createdAt?: string
}
