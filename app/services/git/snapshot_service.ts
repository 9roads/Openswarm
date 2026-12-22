import { isDeepStrictEqual } from 'node:util'
import { proposalValidator } from '#validators/proposal'
import ResearchTree from '#lib/research_tree'
import { secretPattern } from '#lib/protocol'
import type Mission from '#models/mission'
import SwarmException from '#exceptions/swarm_exception'
import { recordValidator, type Admission } from '#validators/publication'
import { pointerValidator } from '#validators/artifact'
import RecordFile from '../../git/record_file.js'
import type { Submission } from '#types/swarm'

// The same parser checks the proposed record, the committed Git snapshot
// and the snapshot read back during disaster recovery.
export default class SnapshotService {
  async parse(
    m: Mission,
    data: Pick<Admission, 'files' | 'commit' | 'filePolicy' | 'manifest'>,
    archived?: Submission
  ): Promise<Submission> {
    const service = await m.service()
    const files = Object.keys(data.files)
    const raw = data.files['swarm.json']
    if (files.some((name) => !service.files.includes(name)) || secretPattern.test(data.commit)) {
      throw new SwarmException('invalid_snapshot', 422)
    }
    const record = await new RecordFile(raw).validate(recordValidator)
    // Archived questions may predate proposal metadata. Only honor an exact
    // match with the admitted record. Restore also checks the entire submission.
    if (record.kind === 'hypothesis' && !isDeepStrictEqual(archived?.record, record))
      await proposalValidator.validate(record)
    if (!service.filePolicy && files.length < 2) throw new SwarmException('invalid_snapshot', 422)
    const inputs: Record<string, Record<string, unknown>> = {}
    const digests: Record<string, string> = {}
    for (const name of files) {
      const file = new RecordFile(data.files[name])
      digests[name] = file.sha256
      if (name !== 'swarm.json' && name !== service.artifactPath) inputs[name] = file.parse()
    }
    const input = await service.validate(record, inputs)
    const submission: Submission = { record, input, digests }
    if (service.filePolicy || data.filePolicy || data.manifest) {
      if (
        !ResearchTree.accepts(service.filePolicy) ||
        !ResearchTree.accepts(data.filePolicy) ||
        !data.manifest
      )
        throw new SwarmException('unknown_file_policy', 422)
      const tree = new ResearchTree(data.manifest)
      if (!tree.valid(service.files, data.files)) throw new SwarmException('invalid_manifest', 422)
      submission.filePolicy = data.filePolicy
      submission.manifest = tree.entries
      // Bind evaluation history to every input without duplicating long paths.
      digests.manifest = tree.identity
      service.validateManifest?.(submission, Boolean(archived))
    }
    if (service.proofPath && inputs[service.proofPath]) {
      submission.proof = inputs[service.proofPath]
    }
    if (service.artifactPath && data.files[service.artifactPath]) {
      submission.artifact = await new RecordFile(data.files[service.artifactPath]).validate(
        pointerValidator
      )
    }
    return submission
  }
}
