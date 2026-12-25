import type { HttpContext } from '@adonisjs/core/http'
import editor from '#config/editor'
import participant from '#config/participant'
import swarm from '#config/swarm'
import type { MissionInfo } from '#lib/protocol'

export default class MissionsController {
  async show({ mission }: HttpContext): Promise<MissionInfo> {
    const { slug, seed, repo } = mission
    const { files, artifactPath, draft, scopes, research, filePolicy, storage } =
      await mission.service()
    return {
      slug,
      sandbox: slug === 'beyond-neptune' ? Boolean(participant.release) : undefined,
      screening: editor.screening.has(slug) || undefined,
      seed,
      repo,
      url: `${swarm.git}/${repo}.git`,
      files,
      artifactPath,
      draft,
      scopes,
      research,
      filePolicy,
      lfsWrites: filePolicy ? swarm.lfsWrites && (storage?.sharing ?? true) : undefined,
    }
  }
}
