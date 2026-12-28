import env from '#start/env'

const mode = env.get('NODE_ENV')

export default {
  slug: 'beyond-neptune' as const,
  name: 'Beyond Neptune',
  summary:
    'Search telescope images for icy worlds, possible dwarf planets and signs of Planet Nine.',
  enabled: mode === 'test' || env.get('SWARM_BEYOND_NEPTUNE', true),
  sharing: mode === 'test' || env.get('SWARM_BEYOND_SHARING', false),
  channel: 'missions/beyondNeptune/progress',
  screening: env.get('SWARM_SCREENING_BEYOND_NEPTUNE', true),
  invites: {
    screening: env.get('SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE'),
    editorial: env.get('SWARM_EDITORIAL_TOKEN_BEYOND_NEPTUNE'),
  },
}
