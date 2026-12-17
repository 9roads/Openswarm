import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import DeviceAuthorizationService from '#services/device_authorization_service'
import { exchangeValidator } from '#validators/device'

@inject()
export default class TokensController {
  constructor(private devices: DeviceAuthorizationService) {}

  async store({ request, response }: HttpContext) {
    const { verifier } = await request.validateUsing(exchangeValidator)
    response.header('Cache-Control', 'no-store')
    const token = await this.devices.exchange(verifier)
    if (!token) return response.accepted({ state: 'waiting' })
    return { token: token.value!.release() }
  }

  async destroy({ auth }: HttpContext) {
    const user = auth.use('api').getUserOrFail()
    await this.devices.revoke(user.id, user.currentAccessToken.name)
    await auth.use('api').invalidateToken()
    return { revoked: true }
  }
}
