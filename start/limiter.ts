import limiter from '@adonisjs/limiter/services/main'

export const traffic = limiter.define('source', ({ request }) =>
  limiter.allowRequests(600).every('1 minute').usingKey(`source:${request.ip()}`)
)
export const account = limiter.define('account', ({ auth }) =>
  limiter.allowRequests(180).every('1 minute').usingKey(`account:${auth.getUserOrFail().id}`)
)
export const publish = limiter.define('push', ({ auth }) =>
  limiter.allowRequests(20).every('1 minute').usingKey(`push:${auth.getUserOrFail().id}`)
)
