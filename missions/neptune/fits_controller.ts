import type { HttpContext } from '@adonisjs/core/http'
import { practice, survey, training } from './survey.js'

export default class FitsController {
  show({ params, response }: HttpContext) {
    const field = params.field
    const sky = training.includes(field) ? practice : survey
    const data = sky.fits(field)
    response.header('Content-Type', 'application/gzip')
    response.header('Content-Disposition', 'attachment; filename="' + field + '.fits.gz"')
    return response.send(data)
  }
}
