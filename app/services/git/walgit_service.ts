import { createHmac } from 'node:crypto'
import SwarmException from '#exceptions/swarm_exception'
import swarm from '#config/swarm'
import type { FilePolicy } from '#types/protocol'
import { limits, reference } from '#lib/protocol'
import { readbackValidator } from '#validators/reconciliation'
import type Mission from '#models/mission'
import type { Publication } from '#types/swarm'

export default class WalgitService {
  ticket(mission: Mission, p: Publication, files: string[], filePolicy?: FilePolicy) {
    const data = Buffer.from(
      JSON.stringify({
        aud: 'walgit:create',
        repo: mission.repo,
        actor: p.owner,
        agent: p.agent,
        push: p.id,
        base: p.base,
        baseRef: p.base === null ? null : reference(p.base),
        tip: p.oid,
        destination: p.ref,
        attempt: p.attempt,
        generation: p.generation,
        action: p.action,
        exp: Math.floor(p.expires_at.getTime() / 1000),
        files,
        filePolicy,
        ...limits,
      })
    ).toString('base64url')
    return data + '.' + createHmac('sha256', swarm.keys.ticket).update(data).digest('base64url')
  }

  async request<T>(path: string, input: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify(input)
    const time = String(Math.floor(Date.now() / 1000))
    const signature = createHmac('sha256', swarm.keys.rpc)
      .update([time, path, body].join('\n'))
      .digest('hex')
    const response = await fetch(swarm.internal + path, {
      method: 'POST',
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(path === '/_swarm/maintain' ? 90000 : 15000),
      headers: {
        'content-type': 'application/json',
        'x-swarm-time': time,
        'x-swarm-signature': signature,
      },
    })
    if (!response.ok) throw new Error(`WalGit ${path} returned ${response.status}`)
    return response.json() as Promise<T>
  }

  async promote(repo: string, p: Publication, pack: Buffer, ticket: string) {
    const command = '0'.repeat(40) + ' ' + p.oid + ' ' + p.ref + '\0report-status\n'
    const packet = (command.length + 4).toString(16).padStart(4, '0') + command + '0000'
    const response = await fetch(swarm.internal + '/' + repo + '.git/git-receive-pack', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
      headers: {
        'content-type': 'application/x-git-receive-pack-request',
        'authorization': 'Bearer ' + ticket,
      },
      body: Buffer.concat([Buffer.from(packet), pack]),
    })
    if (!response.ok) throw new Error('Git promotion unavailable')
    // Git reports a refused pack in its packet stream even with HTTP 200.
    // Leave ambiguous reports to exact-ref readback and reconciliation.
    const report = await response.text()
    if (report.includes('invalid pack, parent or snapshot'))
      throw new SwarmException('git_pack_rejected', 422)
  }

  async instructions(repo: string) {
    const oid = await this.ref(repo, 'refs/heads/main')
    if (oid === null) throw new SwarmException('missing_mission_instructions', 503)
    return oid
  }

  async ref(repo: string, ref: string): Promise<string | null> {
    const raw = await this.request<unknown>('/_swarm/ref', { repo, ref })
    const result = await readbackValidator.validate(raw)
    if (result.repo !== repo || result.ref !== ref) throw new Error('Invalid readback')
    return result.oid
  }
}
