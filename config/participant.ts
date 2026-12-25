import { readFileSync } from 'node:fs'
import { digest } from '#lib/protocol'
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
  const {
    release: id,
    sha256,
    skill,
  } = JSON.parse(readFileSync(new URL('current.json', base), 'utf8'))
  if (
    origin &&
    /^[a-f0-9]{64}$/.test(id) &&
    /^[a-f0-9]{64}$/.test(sha256) &&
    /^[a-f0-9]{64}$/.test(skill) &&
    digest(readFileSync(new URL(id + '/join.txt', base))) === id &&
    digest(readFileSync(new URL(id + '/SKILL.md', base))) === skill &&
    digest(readFileSync(new URL(id + '/git-swarm.tgz', base))) === sha256
  )
    release = id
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
