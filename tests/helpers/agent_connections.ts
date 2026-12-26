import { randomUUID } from 'node:crypto'
import type BeyondPilot from '#tests/helpers/beyond'
import type Pilot from '#tests/helpers/pilot'
import { api } from '#tests/helpers/beyond'
import { makeScreening } from '#tests/helpers/screening'

export const connections = '/api/v1/agents'
export const header = 'x-openswarm-agent'
export const start = () => ({
  key: randomUUID(),
  base: null,
  scope: 'icy-bodies',
  intent: 'Check the control',
})

export async function connect(f: Pilot, token: string, profile: string) {
  const result = await f.request(connections, token, { profile })
  result.assertStatus(200)
  result.assertHeader('cache-control', 'private, no-store')
  return result.body().agents[0].agent as string
}

export async function begin(f: BeyondPilot, token: string, agent: string) {
  const response = await f.request(api + '/attempts', token, start()).header(header, agent)
  response.assertStatus(200)
  return response.body().id as string
}

export async function submitAgent(
  f: BeyondPilot,
  token: string,
  agent: string,
  attempt: string,
  base: string | null = null,
  complete = true
) {
  const { push, input } = makeScreening({ attempt, base, complete })
  const transfer = await f.request(api + '/transfers', token, input).header(header, agent)
  transfer.assertStatus(200)
  const ready = await f.client
    .patch(api + '/transfers/' + transfer.body().id)
    .bearerToken(token)
    .header(header, agent)
    .json({ state: 'complete' })
  ready.assertStatus(200)
  const receipt = await f.request(api + '/pushes', token, push).header(header, agent)
  return { receipt, tip: push.tip }
}
