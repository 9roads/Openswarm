import type Mission from '#models/mission'
import type { Actor } from '#types/swarm'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    mission: Mission
    actor: Actor
  }
}
