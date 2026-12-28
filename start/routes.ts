import '#start/transmit'
import transmit from '@adonisjs/transmit/services/main'
import db from '@adonisjs/lucid/services/db'
import router from '@adonisjs/core/services/router'
import { controllers } from '#generated/controllers'
import { middleware } from '#start/kernel'
import {
  traffic,
  account,
  publish,
  transfer,
  editorSources,
  editorRegistration,
  editorReservation,
} from '#start/limiter'
import '#missions/tracklets/routes'
import '#missions/mosaic/routes'
import '#missions/pack/routes'
import '#missions/neptune/routes'
import '#missions/beyond-neptune/routes'

transmit.registerRoutes((route) => route.use([traffic, middleware.progressStream()]))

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

router
  .get('/missions', [controllers.MissionDirectory, 'show'])
  .use(middleware.silentAuth())
  .as('directory')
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
    router
      .post('/missions/:mission/info/lfs/objects/batch', [controllers.LfsBatches, 'store'])
      .where('mission', /[a-z0-9][a-z0-9-]{0,62}/)
      .use(middleware.lfsAuthentication())
      .as('lfs_batch')
    router.post('/devices', [controllers.Devices, 'store'])
    router.resource('agents', controllers.Agents).only(['index', 'store']).use('*', [api, account])
    router
      .post('/missions/:mission/editors', [controllers.Editors, 'store'])
      .use(editorRegistration)
      .as('editors.register')
    router
      .group(() => {
        router.get('/tasks', [controllers.EditorialTasks, 'index']).as('tasks')
        router
          .get('/reservations/:id/research', [controllers.EditorialResearch, 'index'])
          .as('research')
        router
          .post('/reservations/:id/sources', [controllers.EditorialSources, 'store'])
          .use(editorSources)
          .as('sources')
        router
          .post('/reservations', [controllers.EditorialReservations, 'store'])
          .as('reserve')
          .use(editorReservation)
        router
          .delete('/reservations/:id', [controllers.EditorialReservations, 'destroy'])
          .as('release')
        router
          .post('/reservations/:id/submissions', [controllers.EditorialSubmissions, 'store'])
          .as('submit')
          .use(publish)
      })
      .prefix('/missions/:mission/editor')
      .as('editor')
      .where('id', router.matchers.uuid())
      .use([api, account, middleware.mission({ editor: true })])
    router.post('/tokens', [controllers.Tokens, 'store'])
    router
      .group(() => {
        router.get('/', [controllers.Tokens, 'show']).use(account)
        router.delete('/', [controllers.Tokens, 'destroy'])
      })
      .prefix('/tokens/current')
      .use(api)
    router
      .group(() => {
        router.get('/', [controllers.Missions, 'show']).as('show')
        router
          .get('/unpublished/:oid', [controllers.UnpublishedTips, 'show'])
          .where('oid', /[0-9a-f]{40}/)
          .as('unpublished')
        router.get('/schemas', [controllers.Schemas, 'index']).as('schemas')
        router
          .get('/schemas/:name', [controllers.Schemas, 'show'])
          .where('name', /[a-z][a-z0-9-]{0,47}/)
          .as('schema')
        router.get('/explore', [controllers.Explorations, 'index']).as('explore')
        router.get('/search', [controllers.Searches, 'index']).as('search')
        router.get('/graph', [controllers.Graphs, 'index']).as('graph')
        router
          .get('/graph/:oid', [controllers.Graphs, 'show'])
          .where('oid', /[0-9a-f]{40}/)
          .as('neighborhood')
        router
          .get('/branches/:oid', [controllers.Branches, 'show'])
          .where('oid', /[0-9a-f]{40}/)
          .as('branch')
        router.get('/compare', [controllers.Comparisons, 'index']).as('compare')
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
        router
          .group(() => {
            router
              .group(() => {
                router.post('/', [controllers.Transfers, 'store']).as('transfers')
                router.patch('/:id', [controllers.Transfers, 'update']).as('transfer_completion')
              })
              .use(transfer)
            router.get('/:id', [controllers.Transfers, 'show']).as('transfer')
          })
          .prefix('/transfers')
        router.post('/lfs/credentials', [controllers.LfsCredentials, 'store']).as('lfs_credentials')
        router.get('/artifacts/:id', [controllers.Artifacts, 'show']).as('artifact')
        router.get('/changes', [controllers.Changes, 'index']).as('changes')
        router.get('/reviews', [controllers.SourceReviews, 'index']).as('reviews')
        router
          .group(() => {
            router.get('/', [controllers.Attempts, 'index']).as('active')
            router.post('/', [controllers.Attempts, 'store']).as('start')
            router
              .group(() => {
                router.get('/settlement', [controllers.AttemptSettlements, 'show']).as('settlement')
                router.post('/validations', [controllers.Validations, 'store']).as('validate')
                router.post('/progress', [controllers.AttemptProgress, 'store']).as('progress')
                router.post('/resume', [controllers.Resumptions, 'store']).as('resume')
                router.post('/renew', [controllers.Renewals, 'store']).as('renew')
                router.post('/release', [controllers.Releases, 'store']).as('release')
              })
              .prefix('/:id')
          })
          .prefix('/attempts')
        router.get('/pushes', [controllers.Pushes, 'index']).as('submissions')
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
  })
  .prefix('/m/:mission')
  .use(traffic)
