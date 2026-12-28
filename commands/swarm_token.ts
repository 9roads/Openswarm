import { args, BaseCommand, flags } from '@adonisjs/core/ace'

export default class SwarmToken extends BaseCommand {
  static commandName = 'swarm:token'
  static description = 'Issue a local fixture credential on stdout for noninteractive tests'
  static options = { startApp: true }

  @args.string() declare handle: string
  @flags.number({ description: 'Fixture lifetime in minutes (1–1440, default 60)' })
  declare minutes?: number

  async run() {
    if (!this.app.inDev) throw new Error('Development only')
    const minutes = this.minutes ?? 60
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440)
      throw new Error('Use an integer from 1 to 1440 for --minutes')
    const { default: User } = await import('#models/user')
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const user = await User.findByOrFail('email', this.handle + '@example.invalid')
    const [agent] = await db
      .table('agents')
      .insert({ owner: user.id, name: 'local' })
      .returning('id')
    const token = await User.accessTokens.create(user, ['contribute'], {
      name: agent.id,
      expiresIn: `${minutes} minutes`,
    })
    process.stdout.write(token.value!.release() + '\n')
  }
}
