import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { traffic } from '#start/limiter'

// flow-allow routing: mission controllers live outside Adonis' generated app registry.
router
  .group(() => {
    router.get('/', [() => import('#missions/neptune/neptune_controller'), 'index']).as('neptune')
    router
      .get('/candidates', [() => import('#missions/neptune/candidates_controller'), 'index'])
      .as('neptune.candidates')
    router
      .get('/candidates/:source', [() => import('#missions/neptune/candidates_controller'), 'show'])
      .where('source', /[a-f0-9]{40}/)
      .as('neptune.candidate')
    router
      .get('/sky', [() => import('#missions/neptune/sky_controller'), 'index'])
      .as('neptune.sky')
    router
      .get('/fits/:field', [() => import('#missions/neptune/fits_controller'), 'show'])
      .where('field', /(?:[A-H]0[1-8]|T0[1-3])/)
      .as('neptune.fits')
    router
      .get('/sky/:field', [() => import('#missions/neptune/sky_controller'), 'show'])
      .where('field', /(?:[A-H]0[1-8]|T0[1-3])/)
      .as('neptune.field')
  })
  .prefix('/m/neptune')
  .use([traffic, middleware.silentAuth(), middleware.mission({ slug: 'neptune' })])
