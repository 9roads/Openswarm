import { randomBytes } from 'node:crypto'
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import User from '#models/user'

export default class LocalSeeder extends BaseSeeder {
  static environment = ['development']

  async run() {
    await User.firstOrCreate(
      { email: 'researcher@example.invalid' },
      { fullName: 'Local Researcher', password: randomBytes(32).toString('hex') }
    )
  }
}
