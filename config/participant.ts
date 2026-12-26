import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import Distribution, { pilot } from '../cli/distribution.js'
import { appUrl } from '#config/app'
import env from '#start/env'

// Validate the public assets once at boot. An incomplete release must not
// advertise an unverified setup path or prevent reading the mission.
const base = new URL('../public/openswarm/', import.meta.url)
let origin: string | null = null
let release: string | null = null
try {
  const site = new URL(appUrl)
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(site.hostname)
  if (
    (site.protocol === 'https:' || (site.protocol === 'http:' && local)) &&
    site.pathname === '/' &&
    !site.search &&
    !site.hash &&
    !site.username &&
    !site.password &&
    /^[a-z0-9.:[\]-]+$/i.test(site.host)
  )
    origin = site.origin
  const mode = env.get('NODE_ENV')
  if (origin && (!pilot || mode === 'test' || (local && mode === 'development'))) {
    const { release: id } = JSON.parse(readFileSync(new URL('current.json', base), 'utf8'))
    release = new Distribution(fileURLToPath(base)).verify(id)
  }
} catch {
  // Codegen and a deployment without participant downloads can still boot.
}
export default {
  origin,
  enabled: env.get('SWARM_AGENT_SANDBOX', true),
  get release() {
    return this.enabled ? release : null
  },
}
