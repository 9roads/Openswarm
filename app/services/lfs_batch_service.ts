import { inject } from '@adonisjs/core'
import SwarmException from '#exceptions/swarm_exception'
import type Mission from '#models/mission'
import type { LfsCredential } from '#types/lfs'
import type { LfsBatch } from '#validators/lfs'
import LfsTransferService from '#services/lfs_transfer_service'
import LfsAccessService from '#services/lfs_access_service'
import ArtifactVerificationService from '#services/artifact_verification_service'

@inject()
export default class LfsBatchService {
  constructor(
    private transfers: LfsTransferService,
    private access: LfsAccessService,
    private artifacts: ArtifactVerificationService
  ) {}

  async actions(mission: Mission, grant: LfsCredential, input: LfsBatch) {
    if (input.operation !== grant.operation) throw new SwarmException('wrong_lfs_scope', 403)
    const { rows, expires, pending } =
      grant.operation === 'upload'
        ? await this.transfers.uploads(mission, grant, grant.transfer, input.objects)
        : {
            rows: await this.access.visible(
              mission.slug,
              input.objects.map((o) => o.oid)
            ),
            expires: 0,
            pending: [],
          }
    const staging = await this.artifacts.staging(mission.slug, grant.owner, pending)
    const objects = []
    for (const object of input.objects) {
      const row = rows.find((r) => r.sha256 === object.oid && Number(r.size) === object.size)
      const missing = { ...object, error: { code: 404, message: 'Object unavailable' } }
      if (!row) {
        objects.push(missing)
        continue
      }
      try {
        if (row.state === 'verified') await this.artifacts.assertPinned(row)
        const action =
          grant.operation === 'download'
            ? await this.artifacts.readAction(row)
            : await this.artifacts.writeAction(row, expires, staging)
        objects.push(
          action
            ? { ...object, authenticated: true, actions: { [grant.operation]: action } }
            : object
        )
      } catch {
        objects.push(missing)
      }
    }
    const result = { transfer: 'basic', hash_algo: 'sha256', objects }
    if (Buffer.byteLength(JSON.stringify(result)) > 32768)
      throw new SwarmException('response_limit', 413)
    return result
  }
}
