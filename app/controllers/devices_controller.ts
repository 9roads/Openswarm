import type { HttpContext } from '@adonisjs/core/http'
import { inject } from '@adonisjs/core'
import DeviceAuthorizationService from '#services/device_authorization_service'
import { deviceValidator } from '#validators/device'
import { urlFor } from '@adonisjs/core/services/url_builder'

export default class DevicesController {
  @inject()
  async store({ request, response }: HttpContext, devices: DeviceAuthorizationService) {
    const { challenge } = await request.validateUsing(deviceValidator)
    response.header('Cache-Control', 'no-store')
    await devices.register(challenge)
    return { path: urlFor('authorize', { challenge }) }
  }
}
