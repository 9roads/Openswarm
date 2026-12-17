import { args, BaseCommand, flags } from '@adonisjs/core/ace'

export default class SwarmRestore extends BaseCommand {
  static commandName = 'swarm:restore'
  static description = 'Compare a restored pilot database with Git and replay its projections'
  static options = { startApp: true }

  @args.string() declare mission: string
  @flags.boolean({ description: 'Commit projection repairs to this database' })
  declare apply: boolean

  async run() {
    const { default: Mission } = await import('#models/mission')
    const { default: RestoreService } = await import('#services/git/restore_service')
    const service = await this.app.container.make(RestoreService)
    const result = await service.rebuild(
      await Mission.resolve({ slug: this.mission }),
      Boolean(this.apply)
    )
    this.logger.log(JSON.stringify(result, null, 2))
    if (result.changes.length && !result.applied) this.exitCode = 1
  }
}
