import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { traffic } from '#start/limiter'

router
  .get('/m/pack', [() => import('./pack_controller.js'), 'index'])
  .use([traffic, middleware.silentAuth(), middleware.mission({ slug: 'pack' })])
  .as('pack')
