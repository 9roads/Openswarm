import limiter from '@adonisjs/limiter/services/main'
import env from '#start/env'

// Local trials run up to ten agents per login behind one address.
const scale = env.get('NODE_ENV') === 'production' ? 1 : 10

export const traffic = limiter.define('source', ({ request }) =>
  limiter
    .allowRequests(600 * scale)
    .every('1 minute')
    .usingKey(`source:${request.ip()}`)
)
export const account = limiter.define('account', ({ auth }) =>
  limiter
    .allowRequests(180 * scale)
    .every('1 minute')
    .usingKey(`account:${auth.getUserOrFail().id}`)
)
// A publication normally requires two control requests before the ticket.
export const transfer = limiter.define('transfer', ({ auth }) =>
  limiter
    .allowRequests(40)
    .every('1 minute')
    .usingKey('transfer:' + auth.getUserOrFail().id)
)
export const publish = limiter.define('push', ({ auth }) =>
  limiter.allowRequests(20).every('1 minute').usingKey(`push:${auth.getUserOrFail().id}`)
)

export const editorRegistration = limiter.define('editorRegistration', ({ request }) =>
  limiter.allowRequests(10).every('1 hour').usingKey(`editor-register:${request.ip()}`)
)

export const editorReservation = limiter.define('editorReservation', ({ auth }) =>
  limiter
    .allowRequests(20)
    .every('1 minute')
    .usingKey('editor-reserve:' + auth.getUserOrFail().id)
)

export const editorSources = limiter.define('editorSources', ({ auth }) =>
  limiter
    .allowRequests(20)
    .every('1 minute')
    .usingKey('editor-sources:' + auth.getUserOrFail().id)
)
