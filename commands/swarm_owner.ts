import { args, BaseCommand, flags } from '@adonisjs/core/ace'
import vine from '@vinejs/vine'

export default class SwarmOwner extends BaseCommand {
  static commandName = 'swarm:owner'
  static description = 'Provision an independently verified pilot account'
  static options = { startApp: true }
  @args.string() declare email: string
  @args.string() declare handle: string
  @flags.boolean() declare moderator: boolean
  @flags.string({ description: 'Exempt this account from editor screening for this mission' })
  declare skipScreening?: string

  async run() {
    const { default: User } = await import('#models/user')
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const { default: Mission } = await import('#models/mission')
    const { default: ScreeningGrant } = await import('../app/editorial/screening_grant.js')
    const { default: editor } = await import('#config/editor')
    if (this.skipScreening !== undefined && !editor.screening.has(this.skipScreening)) {
      this.logger.error('Editor screening is not enabled for this mission')
      this.exitCode = 1
      return
    }
    const mission = this.skipScreening
      ? await Mission.resolve({ slug: this.skipScreening })
      : undefined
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
    const owner = await db.transaction(async (trx) => {
      if (mission) await mission.lock(trx)
      const user = await User.create({ email, fullName: handle, password }, { client: trx })
      const [row] = await trx
        .table('owners')
        .insert({ id: user.id, handle, moderator: Boolean(this.moderator) })
        .returning('workspace_id')
      await trx.table('agents').insert({ owner: user.id, name: 'browser' })
      if (mission) await ScreeningGrant.issue(mission.slug, user.id, undefined, trx)
      return row.workspace_id
    })
    this.logger.success('Created ' + handle + ' (' + owner + ')')
    if (mission)
      this.logger.log(
        'All contributor agents on this account skip editor screening for ' +
          mission.slug +
          ' until revoked.'
      )
  }
}
