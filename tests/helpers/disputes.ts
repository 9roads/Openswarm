import type { TestContext } from '@japa/runner/core'
import { record } from '#tests/helpers/pilot'

export default class Disputes {
  static async newDependent({ pilot: f }: TestContext) {
    const author = await f.user('alice')
    const peer = await f.user('bob')
    const source = await f.grant(author.token, { complete: true })
    await f.publish(author.token, source.data)
    const dispute = await f.grant(peer.token, { complete: true })
    dispute.data.files['swarm.json'] = JSON.stringify({
      ...record,
      types: ['dispute'],
      links: [{ target: source.data.tip, relation: 'refutes', why: 'Outlier' }],
    })
    await f.publish(peer.token, dispute.data)
    const { data } = await f.grant(author.token, { complete: true })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      scope: 'field-01',
      links: [{ target: source.data.tip, relation: 'builds_on', why: 'Try another field' }],
    })
    data.files['track.json'] = JSON.stringify({ ids: ['p0', 'p1', 'p2', 'p3'] })
    await f.publish(author.token, data)
    return { peer, data }
  }
}
