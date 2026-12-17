import TrackletsService from '#missions/tracklets/tracklets_service'
import MosaicService from '#missions/mosaic/mosaic_service'

export const missionServices = {
  tracklets: TrackletsService,
  mosaic: MosaicService,
} as const
