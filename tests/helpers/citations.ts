import { api, record } from '#tests/helpers/pilot'
import type Pilot from '#tests/helpers/pilot'

export default class Papers {
  constructor(
    private pilot: Pilot,
    private reader: string
  ) {}

  async publish(token: string, summary: string, target?: string, slug = 'tracklets', tip?: string) {
    const { data } = await this.pilot.grant(token, { complete: true, slug, tip })
    data.files['swarm.json'] = JSON.stringify({
      ...record,
      scope: slug === 'tracklets' ? 'toy-01' : 'diamond',
      summary,
      links: target ? [{ relation: 'builds_on', target, why: 'Adopt the residual model' }] : [],
    })
    await this.pilot.publish(token, data)
    return data.tip
  }

  async search(q: string, offset = 0): Promise<string[]> {
    if (offset > 96) throw new Error('Search failed to reach the end')
    const result = await this.pilot.request(
      api + '/search?q=' + q + '&offset=' + offset,
      this.reader
    )
    result.assertStatus(200)
    const { items, next } = result.body()
    const oids = items.map((item: { oid: string }) => item.oid)
    if (next === null) return oids
    if (next <= offset) throw new Error('Offset did not advance')
    return oids.concat(await this.search(q, next))
  }
}
