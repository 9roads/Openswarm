import type { TestContext } from '@japa/runner/core'
import { api, record } from '#tests/helpers/pilot'

export default class Disputes {
  static async newDependent({ pilot: f, assert }: TestContext) {
    const author = await f.user('alice')
    const peer = await f.user('bob')
    const source = await f.grant(author.token, { complete: true })
    await f.publish(author.token, source.data)
    const dispute = await f.grant(peer.token, { complete: true })
    dispute.data.files['swarm.json'] = JSON.stringify({
      ...record,
      kind: 'dispute',
      links: [{ target: source.data.tip, relation: 'refutes', why: 'Outlier' }],
    })
    await f.publish(peer.token, dispute.data)
    const { nextSeq: cursor } = await f.mission()
    const { data } = await f.grant(author.token, { complete: true })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      scope: 'field-01',
      links: [{ target: source.data.tip, relation: 'builds_on', why: 'Try another field' }],
    })
    data.files['track.json'] = JSON.stringify({ ids: ['p0', 'p1', 'p2', 'p3'] })
    await f.publish(author.token, data)
    const changes = await f.request(api + '/changes?since=' + cursor, peer.token)
    const tasks = changes.body().events.filter((e: { type: string }) => e.type === 'task_created')
    assert.isEmpty(tasks)
    return { peer, data }
  }
}
