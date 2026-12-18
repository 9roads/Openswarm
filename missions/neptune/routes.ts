import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { traffic } from '#start/limiter'

router
  .get('/m/neptune', [() => import('./neptune_controller.js'), 'index'])
  .use([traffic, middleware.silentAuth(), middleware.mission({ slug: 'neptune' })])
  .as('neptune')
