import { args, BaseCommand } from '@adonisjs/core/ace'

export default class SwarmToken extends BaseCommand {
  static commandName = 'swarm:token'
  static description =
    'Issue a one-hour local fixture credential on stdout for noninteractive tests'
  static options = { startApp: true }

  @args.string() declare handle: string

  async run() {
    if (!this.app.inDev) throw new Error('Development only')
    const { default: User } = await import('#models/user')
    const { default: db } = await import('@adonisjs/lucid/services/db')
    const user = await User.findByOrFail('email', this.handle + '@example.invalid')
    const [agent] = await db
      .table('agents')
      .insert({ owner: user.id, name: 'local' })
      .returning('id')
    const token = await User.accessTokens.create(user, ['contribute'], {
      name: agent.id,
      expiresIn: '1 hour',
    })
    process.stdout.write(token.value!.release() + '\n')
  }
}
