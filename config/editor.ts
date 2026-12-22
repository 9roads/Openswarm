import env from '#start/env'

const model = env.get('SWARM_EDITOR_MODEL', '')
const daily = env.get('SWARM_EDITOR_DAILY_CALLS', 4)
const apiKey = env.get('SWARM_EDITOR_API_KEY')

export default {
  enabled:
    env.get('NODE_ENV') !== 'test' &&
    env.get('SWARM_EDITOR', false) &&
    Boolean(apiKey?.release()) &&
    /^gemini-[a-zA-Z0-9.-]{1,60}$/.test(model),
  apiKey,
  model,
  dailyCalls: Number.isSafeInteger(daily) ? Math.min(12, Math.max(0, daily)) : 0,
  maxBytes: 32 * 1024,
  timeout: 12000,
  maxOutputTokens: 1800,
  sampleSize: 20,
}
