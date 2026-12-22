import { errors as shieldErrors } from '@adonisjs/shield'
import app from '@adonisjs/core/services/app'
import { type HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import type { HttpError, StatusPageRange, StatusPageRenderer } from '@adonisjs/core/types/http'

export default class HttpExceptionHandler extends ExceptionHandler {
  override renderError(error: HttpError, ctx: HttpContext) {
    // Driver errors can contain SQL, bound values or storage URLs.
    if (error.status >= 500 && !app.inDev)
      return super.renderError({ status: error.status, message: 'Internal server error' }, ctx)
    return super.renderError(error, ctx)
  }

  /**
   * In debug mode, the exception handler will display verbose errors
   * with pretty printed stack traces.
   */
  protected debug = app.inDev

  /**
   * Status pages are used to display a custom HTML pages for certain error
   * codes. You might want to enable them in production only, but feel
   * free to enable them in development as well.
   */
  protected renderStatusPages = app.inProduction

  /**
   * Status pages is a collection of error code range and a callback
   * to return the HTML contents to send as a response.
   */
  protected statusPages: Record<StatusPageRange, StatusPageRenderer> = {
    '404': (_, { inertia }) => inertia.render('errors/not_found', {}),
    '500..599': (_, { inertia }) => inertia.render('errors/server_error', {}),
  }

  /**
   * The method is used for handling errors and returning
   * response to the client
   */
  async handle(error: unknown, ctx: HttpContext) {
    // A redirect to a page looks like a successful subscription to EventSource clients.
    if (
      error instanceof shieldErrors.E_BAD_CSRF_TOKEN &&
      ['subscribe', 'unsubscribe'].includes(ctx.route?.name ?? '')
    ) {
      return ctx.response.forbidden({ message: 'Session expired' })
    }
    // Stock LFS expects a Basic challenge and a message object, even on a
    // malformed batch or middleware error. Never echo a transfer grant.
    if (ctx.route?.name !== 'lfs_batch') return super.handle(error, ctx)
    const status = (error as HttpError)?.status ?? 500
    ctx.response.header('Cache-Control', 'no-store')
    ctx.response.type('application/vnd.git-lfs+json')
    if (status === 401) ctx.response.header('WWW-Authenticate', 'Basic realm="OpenSwarm"')
    return ctx.response
      .status(status)
      .send({ message: status === 401 ? 'Authentication required' : 'LFS request refused' })
  }

  /**
   * The method is used to report error to the logging service or
   * the a third party error monitoring service.
   *
   * @note You should not attempt to send a response from this method.
   */
  async report(error: unknown, ctx: HttpContext) {
    return super.report(error, ctx)
  }
}
