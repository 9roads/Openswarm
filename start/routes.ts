import db from '@adonisjs/lucid/services/db'
import router from '@adonisjs/core/services/router'

router.on('/').renderInertia('home', {}).as('home')

router
  .get('/readyz', async ({ response }) => {
    try {
      await db.rawQuery('select 1')
      return { status: 'ready' }
    } catch {
      return response.serviceUnavailable({ status: 'unavailable' })
    }
  })
  .as('readiness')
