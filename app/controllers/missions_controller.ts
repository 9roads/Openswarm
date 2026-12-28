import { inject } from '@adonisjs/core'
import WalgitService from '#services/git/walgit_service'
import type { HttpContext } from '@adonisjs/core/http'
import editor from '#config/editor'
import participant from '#config/participant'
import swarm from '#config/swarm'
import type { MissionInfo } from '#lib/protocol'

export default class MissionsController {
  @inject()
  async show(
    { mission, response, screeningGrant }: HttpContext,
    git: WalgitService
  ): Promise<MissionInfo> {
    response.header('Cache-Control', 'private, no-store')
    const { slug, repo } = mission
    const {
      files,
      artifactPath,
      draft,
      scopes,
      research,
      filePolicy,
      storage,
      workspace = true,
    } = await mission.service()
    return {
      slug,
      guest: { workspace, exec: workspace, run: workspace && Boolean(filePolicy) },
      storage:
        filePolicy || artifactPath
          ? {
              origin: swarm.emulator
                ? new URL(swarm.emulatorPublic).origin
                : 'https://storage.googleapis.com',
              bucket: swarm.bucket,
            }
          : undefined,
      screening: editor.screening.has(slug) || undefined,
      screeningExempt: screeningGrant ? true : undefined,
      screeningExemptUntil: screeningGrant?.expiresAt?.toISOString(),
      cliRelease: participant.release ?? undefined,
      instructions: await git.instructions(repo),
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
