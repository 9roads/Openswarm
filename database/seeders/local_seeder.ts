import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import User from '#models/user'
import swarm from '#config/swarm'

export default class LocalSeeder extends BaseSeeder {
  static environment = ['development']

  async run() {
    for (const handle of [
      'researcher',
      'alice',
      'bob',
      'carol',
      'dana',
      ...(swarm.pack || swarm.research ? ['eli', 'finn'] : []),
    ]) {
      const user = await User.firstOrCreate(
        { email: handle + '@example.invalid' },
        {
          fullName: handle === 'researcher' ? 'Local Researcher' : handle,
          password: 'local-demo-only',
        }
      )
      await db
        .table('owners')
        .insert({ id: user.id, handle, moderator: handle === 'dana' })
        .onConflict('id')
        .ignore()
      await db.table('agents').insert({ owner: user.id, name: 'browser' }).onConflict().ignore()
    }
  }
}
