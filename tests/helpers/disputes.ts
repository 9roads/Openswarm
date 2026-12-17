import { randomUUID } from 'node:crypto'
import type { TestContext } from '@japa/runner/core'
import { api, record } from '#tests/helpers/pilot'

export default class Disputes {
  static async claimedReview({ pilot: f, assert }: TestContext) {
    const author = await f.user('alice')
    const first = await f.user('bob')
    const mod = await f.user('reviewer', true)
    const source = await f.grant(author.token, { complete: true })
    await f.publish(author.token, source.data)
    const origin = source.data.tip
    const objection = JSON.stringify({
      ...record,
      kind: 'dispute',
      links: [{ relation: 'refutes', target: origin, why: 'Check the tolerance' }],
    })
    const dispute = async () => {
      const { data } = await f.grant(author.token, { complete: true })
      data.files['swarm.json'] = objection
      await f.publish(author.token, data)
      const board = await f.request(api + '/explore', first.token)
      const reviews = board.body().tasks.filter((task: { rule: string }) => task.rule === 'review')
      assert.lengthOf(reviews, 1)
      assert.equal(reviews[0].origin, origin)
      return reviews[0].id
    }
    const claim = async (id: string, token: string) => {
      const response = await f.request(api + '/tasks/' + id + '/claims', token, {
        key: randomUUID(),
        intent: 'Check tolerance',
      })
      response.assertStatus(200)
      return response.body()
    }
    const previous = await dispute()
    const old = await claim(previous, first.token)
    const resolve = async () => {
      const resolved = await f.request(api + '/moderations', mod.token, {
        action: 'resolve',
        oid: origin,
        reason: 'Verified the model',
      })
      resolved.assertStatus(200)
    }
    return { first, previous, old, origin, resolve, dispute, claim, objection }
  }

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
    assert.lengthOf(tasks, 1)
    return { peer, data, task: tasks[0].entity }
  }
}
