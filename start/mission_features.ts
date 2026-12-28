import beyond from '#missions/beyond-neptune/config'
import type { EditorialMission } from '#types/editor'

// Register services separately so that reading settings never boots a service.
export const directory = {
  get home() {
    return beyond.enabled ? { name: beyond.name, summary: beyond.summary } : null
  },
}

// Only these pages use OpenSwarm's shared investigation board.
export const boardRoutes = ['tracklets', 'mosaic', 'pack', 'neptune'] as const

export const editorialMissions: EditorialMission[] = [beyond]
export const progressChannels = new Map<string, string>([[beyond.slug, beyond.channel]])
