import { inject } from '@adonisjs/core'
import type { HttpContext } from '@adonisjs/core/http'
import AdmissionService from '#services/git/admission_service'
import { admissionValidator } from '#validators/publication'

export default class AdmissionsController {
  @inject()
  async store({ request, logger }: HttpContext, admission: AdmissionService) {
    const start = performance.now()
    const input = await request.validateUsing(admissionValidator)
    let accepted = false
    try {
      const approval = await admission.admit(input)
      accepted = true
      return approval
    } finally {
      logger.info(
        {
          repo: input.repo,
          push: input.push,
          bytes: input.bytes,
          accepted,
          durationMs: Math.round(performance.now() - start),
        },
        'Git admission'
      )
    }
  }
}
