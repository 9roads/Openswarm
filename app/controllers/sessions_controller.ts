import type { HttpContext } from '@adonisjs/core/http'
import app from '@adonisjs/core/services/app'
import limiter from '@adonisjs/limiter/services/main'
import User from '#models/user'
import { loginPageValidator, loginValidator } from '#validators/device'

export default class SessionsController {
  async create({ inertia, request, response }: HttpContext) {
    const { challenge } = await request.validateUsing(loginPageValidator)
    response.header('Cache-Control', 'private, no-store')
    return inertia.render('login', { demo: app.inDev, challenge })
  }

  async store({ request, response, auth, session }: HttpContext) {
    const { email, password, challenge } = await request.validateUsing(loginValidator)
    const ip = request.ip()
    const limits = limiter.multi([
      { key: 'login:' + ip, requests: 20, duration: '1 minute' },
      { key: 'login:' + ip + ':' + email.toLowerCase(), requests: 5, duration: '5 minutes' },
    ])
    const [error, user] = await limits.penalize(() => User.verifyCredentials(email, password))
    if (error) throw error
    await auth.use('web').login(user)
    session.flash('success', 'Signed in.')
    if (challenge) return response.redirect().toRoute('authorize', { challenge })
    return response.redirect().toRoute('directory')
  }

  async destroy({ auth, response, inertia, session }: HttpContext) {
    await auth.use('web').logout()
    inertia.clearHistory()
    session.flash('success', 'Signed out.')
    return response.redirect().toRoute('directory')
  }
}
