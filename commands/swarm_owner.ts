import { args, BaseCommand, flags } from '@adonisjs/core/ace'
import vine from '@vinejs/vine'

export default class SwarmOwner extends BaseCommand {
  static commandName = 'swarm:owner'
  static description = 'Provision an independently verified pilot account'
  static options = { startApp: true }
  @args.string() declare email: string
  @args.string() declare handle: string
  @flags.boolean() declare moderator: boolean

  async run() {
    const { default: User } = await import('#models/user')
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const { email, handle, password } = await vine
      .create({
        email: vine.string().email().maxLength(254),
        handle: vine.string().regex(/^[a-z0-9_-]{2,40}$/),
        password: vine.string().minLength(14).maxLength(256),
      })
      .validate({
        email: this.email,
        handle: this.handle,
        password: await this.prompt.secure('Initial password'),
      })
    await db.transaction(async (trx) => {
      const user = await User.create({ email, fullName: handle, password }, { client: trx })
      await trx.table('owners').insert({ id: user.id, handle, moderator: Boolean(this.moderator) })
      await trx.table('agents').insert({ owner: user.id, name: 'browser' })
    })
    this.logger.success('Created ' + handle)
  }
}
