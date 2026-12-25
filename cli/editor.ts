import { parseArgs } from 'node:util'
import type { Client } from './client.js'
import { oidPattern } from '../lib/protocol.js'

// Editorial credentials are distinct from the participant login. No joined
// workspace, checkout, device grant or local Git configuration is needed.
export default class Editor {
  constructor(private api: Client) {}
  research(args: string[]) {
    const {
      positionals: [view, ...sources],
      values: { mission, reservation, ...filters },
    } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        mission: { type: 'string' },
        reservation: { type: 'string' },
        json: { type: 'boolean' },
        scope: { type: 'string' },
        kind: { type: 'string' },
        q: { type: 'string' },
        from: { type: 'string' },
        until: { type: 'string' },
        before: { type: 'string' },
        offset: { type: 'string' },
        checks: { type: 'string' },
        links: { type: 'string' },
        files: { type: 'string' },
      },
    })
    if (!process.env.SWARM_TOKEN || !process.env.SWARM_API)
      throw new Error('Set SWARM_API and SWARM_TOKEN for this editor session')
    if (!mission || !/^[a-z0-9-]+$/.test(mission)) throw new Error('Expected --mission SLUG')
    const root = '/missions/' + mission
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(filters))
      if (typeof value === 'string') query.set(key, value)
    if (view === 'explore' || view === 'search')
      return this.api.request(root + '/' + view + '?' + query)
    if (view === 'inspect') {
      if (sources.length !== 1 || !oidPattern.test(sources[0]))
        throw new Error('Expected one full commit ID')
      return this.api.request(root + '/contributions/' + sources[0] + '?' + query)
    }
    if (!reservation || !/^[0-9a-f-]{36}$/.test(reservation))
      throw new Error('Expected --reservation ID')
    const path = root + '/editor/reservations/' + reservation
    if (view === 'sources') {
      if (!sources.length || sources.some((oid) => !oidPattern.test(oid)))
        throw new Error('Expected full commit IDs')
      return this.api.request(path + '/sources', { oids: sources })
    }
    if (!['changes', 'reports', 'discoveries', 'journal'].includes(view) || sources.length)
      throw new Error(
        'Expected changes, reports, discoveries, journal, sources, explore, search or inspect'
      )
    query.set('view', view)
    return this.api.request(path + '/research?' + query)
  }
}
