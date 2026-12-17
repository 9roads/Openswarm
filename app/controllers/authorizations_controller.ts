import type { HttpContext } from '@adonisjs/core/http'
import { inject } from '@adonisjs/core'
import DeviceAuthorizationService from '#services/device_authorization_service'
import DeviceTransformer from '#transformers/device_transformer'
import { delegateModeration } from '#abilities/main'
import { approvalValidator } from '#validators/device'

@inject()
export default class AuthorizationsController {
  constructor(private devices: DeviceAuthorizationService) {}

  async show({ params, auth, inertia, bouncer, session, response }: HttpContext) {
    const { challenge } = params
    response.header('Cache-Control', 'private, no-store')
    inertia.encryptHistory()
    // The CLI can exchange the code before this redirect arrives.
    if (session.flashMessages.get('approvedDevice') === challenge)
      return inertia.render('device_status', { approved: true })
    if (!(await this.devices.pending(challenge)))
      return inertia.render('device_status', { approved: false })
    if (!auth.user) return response.redirect().withQs({ challenge }).toRoute('login')
    return inertia.render('authorize', {
      challenge: DeviceTransformer.transform({ challenge }),
      email: auth.user.email,
      canDelegate: () => bouncer.allows(delegateModeration),
    })
  }

  async store({ auth, params, response, request, bouncer, session }: HttpContext) {
    const { challenge } = params
    const owner = auth.getUserOrFail().id
    const { moderation = false } = await request.validateUsing(approvalValidator)
    if (moderation && !(await bouncer.allows(delegateModeration))) {
      session.flash('error', 'Moderation access is no longer available.')
      return response.redirect().toRoute('authorize', { challenge })
    }
    const approved = await this.devices.approve(challenge, owner, moderation)
    if (approved) {
      session.flash('approvedDevice', challenge)
      session.flash('success', 'You approved a new device.')
    }
    return response.redirect().toRoute('authorize', { challenge })
  }
}
