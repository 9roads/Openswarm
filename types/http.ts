import type { EditorScope } from '#types/editor'
import type Mission from '#models/mission'
import type { LfsCredential } from '#types/lfs'
import type { Actor } from '#types/swarm'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    mission: Mission
    actor: Actor
    editorScope: EditorScope
    lfsGrant: LfsCredential
  }
}
