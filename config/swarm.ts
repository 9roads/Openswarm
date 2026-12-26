import env from '#start/env'

const production = env.get('NODE_ENV') === 'production'
const keys = {
  ticket: env.get('SWARM_TICKET_KEY')?.release(),
  admission: env.get('SWARM_ADMISSION_KEY')?.release(),
  rpc: env.get('SWARM_RPC_KEY')?.release(),
  events: env.get('SWARM_EVENTS_KEY')?.release(),
}

for (const [purpose, value] of Object.entries(keys)) {
  if (production && (!value || value.length < 32 || value.startsWith('development-only-'))) {
    throw new Error(`Missing production key for ${purpose}`)
  }
}

const schedulerEmail = env.get('SWARM_SCHEDULER_EMAIL')
if (
  production &&
  (!schedulerEmail?.endsWith('.iam.gserviceaccount.com') ||
    new Set(Object.values(keys)).size !== Object.keys(keys).length)
)
  throw new Error('Production requires a scheduler service account and distinct service keys')
const lease = env.get('SWARM_LEASE_MINUTES', 15)
const maxHold = env.get('SWARM_MAX_MINUTES', 120)
if (
  !Number.isSafeInteger(lease) ||
  !Number.isSafeInteger(maxHold) ||
  lease < 1 ||
  lease > maxHold ||
  maxHold > 1440
)
  throw new Error('Invalid lease interval or maximum duration')

const git = env.get('WALGIT_PUBLIC_URL', 'http://127.0.0.1:58080')
const internal = env.get('WALGIT_INTERNAL_URL', git)
const prefix = env.get('SWARM_PREFIX', '')
if (prefix && !/^([a-zA-Z0-9_-]+\/)+$/.test(prefix))
  throw new Error('Use a relative store prefix ending in a slash')
if (
  production &&
  (env.get('SWARM_ARTIFACT_EMULATOR') ||
    env.get('STORAGE_EMULATOR_HOST') ||
    !env.get('SWARM_ARTIFACT_BUCKET') ||
    [git, internal, env.get('APP_URL')].some(
      (url) => new URL(url).protocol !== 'https:' || new URL(url).origin !== url
    ))
) {
  throw new Error('Production requires HTTPS endpoints and a private artifact bucket')
}

const project = env.get('GOOGLE_CLOUD_PROJECT')
const apiKey = env.get('SWARM_GEMINI_API_KEY')
const embeddings = env.get('NODE_ENV') !== 'test' && env.get('SWARM_EMBEDDINGS', false)
const provider = apiKey?.release()
  ? { apiKey }
  : project
    ? { project, location: env.get('SWARM_EMBEDDING_LOCATION', 'global') }
    : null
if (embeddings && !provider)
  throw new Error('Set SWARM_GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT to enable Gemini embeddings')

const publicKey = env.get('PACK_PUBLIC_KEY')
const run = env.get('PACK_RUN_ID')
if (
  !production &&
  (publicKey || run) &&
  (!publicKey || !run || !/^[a-f0-9]{64}$/.test(publicKey) || !/^[a-z0-9-]{1,48}$/.test(run))
) {
  throw new Error('Set a valid local Pack public key and run ID together')
}

export default {
  beyond: !production && (env.get('NODE_ENV') === 'test' || env.get('SWARM_BEYOND_NEPTUNE', false)),
  beyondSharing: env.get('NODE_ENV') === 'test' || env.get('SWARM_BEYOND_SHARING', false),
  research: !production && (env.get('NODE_ENV') === 'test' || env.get('SWARM_RESEARCH', false)),
  adaptive: env.get('SWARM_ADAPTIVE_EXPLORATION', true),
  lfsWrites: env.get('NODE_ENV') === 'test' || env.get('SWARM_LFS_WRITES', false),
  pack: !production && publicKey && run ? { publicKey, run } : null,
  git,
  internal,
  prefix,
  embeddings: embeddings ? provider : null,
  scheduler: schedulerEmail
    ? { email: schedulerEmail, audience: new URL('/internal/reconcile', env.get('APP_URL')).href }
    : null,
  keys: {
    ticket: keys.ticket ?? 'development-only-ticket-change-before-launch',
    admission: keys.admission ?? 'development-only-admission-change-before-launch',
    rpc: keys.rpc ?? 'development-only-rpc-change-before-launch',
    events: keys.events ?? 'development-only-events-change-before-launch',
    scheduler:
      env.get('SWARM_SCHEDULER_KEY')?.release() ??
      'development-only-scheduler-change-before-launch',
  },
  lease,
  maxHold,
  activeAttemptsPerOwner: 10,
  bucket:
    env.get('NODE_ENV') === 'test'
      ? 'openswarm-artifacts-test'
      : env.get('SWARM_ARTIFACT_BUCKET', 'openswarm-artifacts'),
  emulator: production ? undefined : env.get('SWARM_ARTIFACT_EMULATOR', 'http://127.0.0.1:54443'),
  emulatorPublic: env.get('SWARM_ARTIFACT_PUBLIC_URL', 'http://127.0.0.1:54443'),
}
