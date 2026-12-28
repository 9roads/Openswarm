import type { HttpContext } from '@adonisjs/core/http'
import participant from '#config/participant'
import { directory } from '#start/mission_features'
import MissionTransformer from '#transformers/mission_transformer'

export default class MissionDirectoryController {
  show({ inertia, response }: HttpContext) {
    response.header('Cache-Control', 'private, no-store')
    return inertia.render('directory', {
      site: directory.home,
      directoryCommands: participant.origin
        ? MissionTransformer.connection(participant.origin)
        : null,
    })
  }
}
