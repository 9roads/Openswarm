import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import type {
  FilePolicy,
  ResearchFile,
  ResearchPolicy,
  ExplorationDecision,
  ResearchActivity,
} from '#types/protocol'
import type { StoredFile, Transfer } from '#types/lfs'
import type { Checklist, ResearchProgress, DiscoveryReview } from '#types/discovery'
import type Mission from '#models/mission'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { ResearchRecord, ArtifactPointer } from '#lib/protocol'
import type { ArtifactInput } from '#validators/artifact'
export type Trx = TransactionClientContract
// A transaction-bound query keeps large sets of affected receipts in PostgreSQL.
export type ReviewSelection = { query: ReturnType<Trx['knexRawQuery']> } | null
export type ResearchChange = string[] | { owner: number } | null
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
  base: string | null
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
  scope?: string | null
  activity: ResearchActivity
  decision: ExplorationDecision | null
  id: string
  base: string | null
  tip: string | null
  intent: string
  generation: number
  outcome: string
  expires_at: Date
  created_at: Date
}
export type DraftIssue = { file: string; field: string; code: string; message: string }

export interface MissionService {
  readonly workspace?: boolean
  filePolicy?: FilePolicy
  storage?: { owner: number; mission: number; alert: number; sharing: boolean }
  editorial?: import('#types/editor').EditorialBrief
  explicitScope?: boolean
  allowSameOwnerRepeats?: boolean
  // A Verify investigation can also resolve a formal objection with a new result.
  allowObjectionReviews?: boolean
  research: ResearchPolicy
  skySearchPercent?: number
  schemas?: {
    names: readonly string[]
    describe(name: string, variant?: string): object | undefined
    omitScore?: boolean
    diagnose?(issue: DraftIssue, files: Record<string, string>): DraftIssue
  }
  // Metadata references inherit the visibility of their corresponding Git links.
  metadataLinks?: Record<string, string | readonly string[]>
  checklist?(
    mission: string,
    pivot: string,
    offset: number,
    owner: number | undefined,
    checks?: string
  ): Promise<Checklist>
  progress?: {
    read(mission: string): Promise<ResearchProgress>
    review?(mission: string, oid: string): Promise<DiscoveryReview | undefined>
    refresh(mission: string): Promise<void>
    // null means to rebuild from all receipts in SQL instead of returning an unbounded list.
    reconsider?(mission: string, changed: ResearchChange, trx: Trx): Promise<ReviewSelection>
    // Include restricted receipts in the index. Only read grants credit.
    index(contributions: Published[], trx: Trx): Promise<void>
  }
  proofPath?: string
  // Only read-only checks run for staged drafts. Authorization may record a proof.
  checkEvidence?(
    submission: Submission,
    context: Pick<Publication, 'mission' | 'owner'>,
    trx: Trx,
    sources: Parameters<NonNullable<MissionService['authorize']>>[3]
  ): Promise<void>
  authorize?(
    submission: Submission,
    publication: Publication,
    trx: Trx,
    sources: {
      oid: string
      owner: number | null
      scope: string
      kind: string
      extension: {
        artifact?: ArtifactPointer
        input: Record<string, unknown>
        metadata?: Record<string, unknown>
      }
    }[]
  ): Promise<void>
  files: string[]
  scopes: string[]
  draft: Record<string, unknown>
  artifactPath: string | null
  validate(
    record: ResearchRecord,
    files: Record<string, unknown>,
    manifest: ResearchFile[]
  ): Promise<Record<string, unknown>>
  verify(submission: Submission): Verdict
  resetProjection?(mission: string, trx: Trx): Promise<void>
  // Restore streams each derived table separately. Give each a stable, unique order.
  projections?(mission: string, trx: Trx): DatabaseQueryBuilderContract[]
  projectBatch?(contributions: Published[], trx: Trx): Promise<boolean | void>
  onPublished(contribution: Published, trx: Trx): Promise<void>
}
// Basic transfers reserve a manifest together. Only direct uploads use a key per artifact.
export type ArtifactAllocation = Omit<ArtifactInput, 'key'> & { key: string | null }

export interface Artifact {
  id: string
  mission: string
  owner: number
  staging: string
  upload_session: string | null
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
