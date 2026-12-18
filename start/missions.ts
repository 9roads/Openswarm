import NeptuneService from '#missions/neptune/neptune_service'
import TrackletsService from '#missions/tracklets/tracklets_service'
import MosaicService from '#missions/mosaic/mosaic_service'
import PackService from '#missions/pack/pack_service'
import swarm from '#config/swarm'

export const missionServices = {
  tracklets: TrackletsService,
  ...(swarm.research ? { neptune: NeptuneService } : {}),
  mosaic: MosaicService,
  ...(swarm.pack ? { pack: PackService } : {}),
} as const
