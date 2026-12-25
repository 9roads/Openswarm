/*
|--------------------------------------------------------------------------
| Environment variables service
|--------------------------------------------------------------------------
|
| The `Env.create` method creates an instance of the Env service. The
| service validates the environment variables and also cast values
| to JavaScript data types.
|
*/

import { Env } from '@adonisjs/core/env'

export default await Env.create(new URL('../', import.meta.url), {
  // Node
  NODE_ENV: Env.schema.enum(['development', 'production', 'test'] as const),
  PORT: Env.schema.number(),
  HOST: Env.schema.string({ format: 'host' }),
  LOG_LEVEL: Env.schema.string(),

  // App
  APP_KEY: Env.schema.secret(),
  APP_URL: Env.schema.string({ format: 'url', tld: false }),

  // Session
  SESSION_DRIVER: Env.schema.enum(['cookie', 'memory', 'database'] as const),

  // Database
  DB_HOST: Env.schema.string({ format: 'host' }),
  DB_PORT: Env.schema.number(),
  DB_USER: Env.schema.string(),
  DB_PASSWORD: Env.schema.secret(),
  DB_TEST_DATABASE: Env.schema.string.optional(),
  DB_DATABASE: Env.schema.string(),

  LIMITER_STORE: Env.schema.enum.optional(['database', 'memory'] as const),
  WALGIT_INTERNAL_URL: Env.schema.string.optional(),
  WALGIT_PUBLIC_URL: Env.schema.string.optional(),
  SWARM_ADMISSION_KEY: Env.schema.secret.optional(),
  SWARM_RPC_KEY: Env.schema.secret.optional(),
  SWARM_TICKET_KEY: Env.schema.secret.optional(),
  SWARM_EVENTS_KEY: Env.schema.secret.optional(),
  SWARM_SCHEDULER_EMAIL: Env.schema.string.optional(),
  SWARM_SCHEDULER_KEY: Env.schema.secret.optional(),
  SWARM_BEYOND_NEPTUNE: Env.schema.boolean.optional(),
  SWARM_AGENT_SANDBOX: Env.schema.boolean.optional(),
  SWARM_SCREENING_BEYOND_NEPTUNE: Env.schema.boolean.optional(),
  SWARM_BEYOND_SHARING: Env.schema.boolean.optional(),
  SWARM_RESEARCH: Env.schema.boolean.optional(),
  SWARM_ADAPTIVE_EXPLORATION: Env.schema.boolean.optional(),
  SWARM_LFS_WRITES: Env.schema.boolean.optional(),
  PACK_PUBLIC_KEY: Env.schema.string.optional(),
  PACK_RUN_ID: Env.schema.string.optional(),
  SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE: Env.schema.secret.optional(),
  SWARM_EDITORIAL_TOKEN_BEYOND_NEPTUNE: Env.schema.secret.optional(),
  SWARM_EMBEDDINGS: Env.schema.boolean.optional(),
  SWARM_GEMINI_API_KEY: Env.schema.secret.optional(),
  GOOGLE_CLOUD_PROJECT: Env.schema.string.optional(),
  SWARM_EMBEDDING_LOCATION: Env.schema.enum.optional(['global', 'eu', 'us'] as const),
  SWARM_PREFIX: Env.schema.string.optional(),
  SWARM_LEASE_MINUTES: Env.schema.number.optional(),
  SWARM_MAX_MINUTES: Env.schema.number.optional(),
  SWARM_ARTIFACT_BUCKET: Env.schema.string.optional(),
  SWARM_ARTIFACT_PUBLIC_URL: Env.schema.string.optional(),
  SWARM_ARTIFACT_EMULATOR: Env.schema.string.optional(),
  STORAGE_EMULATOR_HOST: Env.schema.string.optional(),
})
