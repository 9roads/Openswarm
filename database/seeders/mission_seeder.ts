import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import Mission from '#models/mission'
import WalgitService from '#services/git/walgit_service'
import { missionServices } from '#start/missions'

export default class MissionSeeder extends BaseSeeder {
  async run() {
    const git = new WalgitService()
    for (const slug of Object.keys(missionServices)) {
      const repo = 'openswarm/' + slug
      await git.instructions(repo)
      await db.transaction(async (trx) => {
        await trx.table('missions').insert({ slug, repo }).onConflict('slug').ignore()
        await Mission.query({ client: trx }).where({ slug, repo }).firstOrFail()
      })
    }
  }
}
