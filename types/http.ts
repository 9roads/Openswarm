import type { EditorScope } from '#types/editor'
import type Mission from '#models/mission'
import type ScreeningGrant from '../app/editorial/screening_grant.js'
import type { LfsCredential } from '#types/lfs'
import type { Actor } from '#types/swarm'

declare module '@adonisjs/core/http' {
  interface HttpContext {
    mission: Mission
    actor: Actor
    screeningGrant?: ScreeningGrant
    editorScope: EditorScope
    lfsGrant: LfsCredential
  }
}
