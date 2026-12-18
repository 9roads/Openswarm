import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import Mission from '#models/mission'
import WalgitService from '#services/git/walgit_service'
import swarm from '#config/swarm'

export default class MissionSeeder extends BaseSeeder {
  async run() {
    const git = new WalgitService()
    for (const [slug, seed, scope, summary] of [
      [
        'tracklets',
        'bdf1f5a079fad77c696f793b7bd8c2da42acf880',
        'toy-01',
        'Test constant motion in four synthetic frames.',
      ],
      [
        'mosaic',
        '6e1177f22692a5841c1b93f05277a98b5d5690c0',
        'diamond',
        'Solve a five by five picture puzzle.',
      ],
      ...(swarm.research
        ? [
            [
              'neptune',
              'cb149f9ebddbdc4c75abe73fa01a2bd25225c6b8',
              'icy-bodies',
              'Investigate the synthetic outer solar system.',
            ],
          ]
        : []),
      ...(swarm.pack
        ? [
            [
              'pack',
              '7c774ed7d62bf5c7c1961dd21a1e0ceaeeebbbdd',
              'sensors',
              'Compress the synthetic recording losslessly.',
            ],
          ]
        : []),
    ]) {
      const repo = 'openswarm/' + slug
      if ((await git.ref(repo, 'refs/heads/main')) !== seed)
        throw new Error('Unexpected seed for ' + repo)
      await db.transaction(async (trx) => {
        await trx.table('missions').insert({ slug, repo, seed }).onConflict('slug').ignore()
        await Mission.query({ client: trx }).where({ slug, repo, seed }).firstOrFail()
        await trx
          .table('contributions')
          .insert({ mission: slug, oid: seed, scope, kind: 'seed', summary })
          .onConflict(['mission', 'oid'])
          .ignore()
      })
    }
  }
}
