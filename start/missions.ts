import beyond from '#missions/beyond-neptune/config'
import BeyondNeptuneService from '#missions/beyond-neptune/beyond_neptune_service'
import NeptuneService from '#missions/neptune/neptune_service'
import TrackletsService from '#missions/tracklets/tracklets_service'
import MosaicService from '#missions/mosaic/mosaic_service'
import PackService from '#missions/pack/pack_service'
import swarm from '#config/swarm'

export const missionServices = {
  tracklets: TrackletsService,
  ...(beyond.enabled ? { [beyond.slug]: BeyondNeptuneService } : {}),
  ...(swarm.research ? { neptune: NeptuneService } : {}),
  mosaic: MosaicService,
  ...(swarm.pack ? { pack: PackService } : {}),
} as const
