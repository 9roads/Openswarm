import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { traffic } from '#start/limiter'

router
  .get('/m/mosaic', [() => import('./mosaic_controller.js'), 'index'])
  .use([traffic, middleware.silentAuth(), middleware.mission({ slug: 'mosaic' })])
  .as('mosaic')
