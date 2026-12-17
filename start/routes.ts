import db from '@adonisjs/lucid/services/db'
import router from '@adonisjs/core/services/router'
import { controllers } from '#generated/controllers'
import { middleware } from '#start/kernel'
import { traffic, account, publish } from '#start/limiter'
import '#missions/tracklets/routes'
import '#missions/mosaic/routes'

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

router.on('/').renderInertia('home', {}).use(middleware.silentAuth()).as('home')
const web = middleware.auth({ guards: ['web'] })
const api = middleware.auth({ guards: ['api'] })
const challenge = /[a-f0-9]{64}/
router.get('/login', [controllers.Sessions, 'create']).as('login')
router.post('/login', [controllers.Sessions, 'store']).as('sign_in')
router.delete('/logout', [controllers.Sessions, 'destroy']).use(web).as('sign_out')
router
  .get('/authorize/:challenge', [controllers.Authorizations, 'show'])
  .where('challenge', challenge)
  .use(middleware.silentAuth())
  .as('authorize')
router
  .post('/authorize/:challenge', [controllers.Authorizations, 'store'])
  .where('challenge', challenge)
  .use(web)
  .as('approve')
router
  .group(() => {
    router.post('/devices', [controllers.Devices, 'store'])
    router.post('/tokens', [controllers.Tokens, 'store'])
    router.delete('/tokens/current', [controllers.Tokens, 'destroy']).use(api)
    router
      .group(() => {
        router.get('/', [controllers.Missions, 'show']).as('show')
        router
          .get('/unpublished/:oid', [controllers.UnpublishedTips, 'show'])
          .where('oid', /[0-9a-f]{40}/)
          .as('unpublished')
        router.get('/explore', [controllers.Explorations, 'index']).as('explore')
        router.get('/search', [controllers.Searches, 'index']).as('search')
        router
          .get('/contributions/:oid', [controllers.Contributions, 'show'])
          .where('oid', /[0-9a-f]{40}/)
          .as('inspect')
        router
          .group(() => {
            router.post('/artifacts', [controllers.Artifacts, 'store']).as('artifacts')
            router
              .post('/artifacts/:id/complete', [controllers.ArtifactCompletions, 'store'])
              .as('artifact_complete')
            router.post('/moderations', [controllers.Moderations, 'store']).as('moderate')
            router.post('/pushes', [controllers.Pushes, 'store']).as('push')
          })
          .use(publish)
        router.get('/artifacts/:id', [controllers.Artifacts, 'show']).as('artifact')
        router.get('/changes', [controllers.Changes, 'index']).as('changes')
        router.post('/tasks', [controllers.Tasks, 'store']).as('tasks')
        router.post('/tasks/:id/claims', [controllers.Claims, 'store']).as('claim')
        router.post('/attempts', [controllers.Attempts, 'store']).as('start')
        router.post('/attempts/:id/resume', [controllers.Resumptions, 'store']).as('resume')
        router.post('/attempts/:id/renew', [controllers.Renewals, 'store']).as('renew')
        router.post('/attempts/:id/release', [controllers.Releases, 'store']).as('release')
        router.get('/pushes/:id', [controllers.Pushes, 'show']).as('status')
        router.post('/pushes/:id/confirm', [controllers.Confirmations, 'store']).as('confirm')
      })
      .prefix('/missions/:mission')
      .where('id', router.matchers.uuid())
      .as('missions')
      .use([api, account, middleware.mission()])
  })
  .prefix('/api/v1')
  .use(traffic)

router
  .group(() => {
    router.post('/git/admit', [controllers.Admissions, 'store'])
    router.post('/git/events', [controllers.GitEvents, 'store'])
    router.post('/reconcile', [controllers.Reconciliations, 'store'])
  })
  .prefix('/internal')

router
  .group(() => {
    router
      .get('/changes', [controllers.PublicCursors, 'show'])
      .use(middleware.mission())
      .as('public_changes')
    router
      .post('/tasks/:id/claims', [controllers.WebClaims, 'store'])
      .where('id', router.matchers.uuid())
      .use([web, middleware.mission()])
      .as('web_claim')
  })
  .prefix('/m/:mission')
  .use(traffic)
