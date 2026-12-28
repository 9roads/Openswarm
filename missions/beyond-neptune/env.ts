import { Env } from '@adonisjs/core/env'

export const beyondEnvironment = {
  SWARM_BEYOND_NEPTUNE: Env.schema.boolean.optional(),
  SWARM_SCREENING_BEYOND_NEPTUNE: Env.schema.boolean.optional(),
  SWARM_BEYOND_SHARING: Env.schema.boolean.optional(),
  SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE: Env.schema.secret.optional(),
  SWARM_EDITORIAL_TOKEN_BEYOND_NEPTUNE: Env.schema.secret.optional(),
}
