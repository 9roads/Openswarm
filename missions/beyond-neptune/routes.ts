import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { traffic } from '#start/limiter'

// flow-allow routing: mission controllers live outside Adonis' generated app registry.
router
  .group(() => {
    router
      .get('/', [() => import('#missions/beyond-neptune/progress_controller'), 'show'])
      .as('beyond-neptune')
    router
      .group(() => {
        router
          .get('/discoveries', [
            () => import('#missions/beyond-neptune/discoveries_controller'),
            'index',
          ])
          .as('discoveries')
        router
          .get('/research', [() => import('#missions/beyond-neptune/research_controller'), 'index'])
          .as('research')
        router
          .get('/research/:oid', [
            () => import('#missions/beyond-neptune/evidence_controller'),
            'show',
          ])
          .where('oid', /[a-f0-9]{40}/)
          .as('evidence')
        router
          .get('/updates', [() => import('#missions/beyond-neptune/history_controller'), 'index'])
          .as('history')
        router
          .get('/graph', [() => import('#missions/beyond-neptune/graph_controller'), 'index'])
          .as('graph')
        router
          .get('/changes', [() => import('#missions/beyond-neptune/cursor_controller'), 'show'])
          .as('cursor')
      })
      .as('beyond')
  })
  .prefix('/m/beyond-neptune')
  .use([traffic, middleware.silentAuth(), middleware.mission({ slug: 'beyond-neptune' })])
