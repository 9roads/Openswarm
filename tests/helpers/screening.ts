import { createHash, randomUUID } from 'node:crypto'
import ace from '@adonisjs/core/services/ace'
import SwarmScreening from '../../commands/swarm_screening.js'
import type { ParticipantIdentity } from '#types/protocol'
import ResearchTree, { researchPolicy, attributes } from '#lib/research_tree'
import type BeyondPilot from '#tests/helpers/beyond'
import { api } from '#tests/helpers/beyond'
import { pointer } from '#tests/helpers/lfs'
import type TestEditor from '#tests/helpers/editor'
import { reservations } from '#tests/helpers/editor'

export const submit = (id: string) => reservations + '/' + id + '/submissions'

export async function deviceIdentity(f: BeyondPilot, token: string): Promise<ParticipantIdentity> {
  const identity = await f.request('/api/v1/tokens/current', token)
  identity.assertStatus(200)
  return identity.body()
}

export async function screeningCommand(
  action: string,
  { owner }: Pick<ParticipantIdentity, 'owner'>,
  slug = 'beyond-neptune',
  ...flags: string[]
) {
  const command = await ace.create(SwarmScreening, [action, slug, owner, ...flags])
  await command.exec()
  return command
}

export async function trustedDevice(f: BeyondPilot) {
  const user = await f.user()
  const identity = await deviceIdentity(f, user.token)
  const grant = await screeningCommand('grant', identity, 'beyond-neptune', '--hours=1')
  grant.assertSucceeded()
  grant.assertLogMatches(/"status":"active","expiresAt":/)
  return { ...user, identity }
}

export async function trustedSubmission(f: BeyondPilot) {
  const { token } = await trustedDevice(f)
  const { id } = await f.start(token)
  const input = await prepare(f, token, id, null, true)
  const result = await f.request(api + '/pushes', token, input)
  result.assertStatus(200)
  return { token, id, input, result }
}

export async function trustedChild(f: BeyondPilot) {
  const { token } = await f.user()
  const identity = await deviceIdentity(f, token)
  const { id } = await f.start(token)
  const first = await prepare(f, token, id)
  const parent = await f.request(api + '/pushes', token, first)
  parent.assertBodyContains({ state: 'pending' })
  const grant = await screeningCommand('grant', identity)
  grant.assertSucceeded()
  const next = await prepare(f, token, id, first.tip, true)
  const child = await f.request(api + '/pushes', token, next)
  child.assertBodyContains({ state: 'waiting' })
  return { token, identity, id, first, parent, next, child }
}

export async function publishedSlice(f: BeyondPilot) {
  const peer = await f.user('peer')
  const slice = await f.readySlice(peer.token)
  const granted = await f.request(api + '/pushes', peer.token, slice.push)
  granted.assertStatus(200)
  slice.data.push = granted.body().id
  await f.publish(peer.token, slice.data)
  return { peer, slice }
}

export async function queue(
  f: BeyondPilot,
  token: string,
  proposal: ReturnType<typeof makeScreening>
) {
  const transfer = await f.request(api + '/transfers', token, proposal.input)
  transfer.assertStatus(200)
  await f.finishTransfer(token, transfer.body().id)
  const queued = await f.request(api + '/pushes', token, proposal.push)
  queued.assertStatus(202)
}

export function makeScreening({
  attempt,
  base,
  complete = false,
  citation,
  slice,
}: {
  attempt: string
  base: string | null
  complete?: boolean
  citation?: string | string[]
  slice?: Awaited<ReturnType<BeyondPilot['readySlice']>>
}) {
  const key = randomUUID()
  const targets = citation ? [citation].flat() : []
  const files: Record<string, string> = {
    'swarm.json':
      JSON.stringify({
        v: 1,
        scope: 'icy-bodies',
        types: ['failure'],
        links: targets.map((target) => ({
          relation: 'builds_on',
          target,
          why: 'Check a prior assumption.',
        })),
        summary: 'The control yielded no detections. ' + key,
      }) + '\n',
  }
  if (slice) files['inputs.json'] = slice.data.files['inputs.json']
  const snapshotFiles: Record<string, string> = { '.gitattributes': attributes, ...files }
  if (slice)
    snapshotFiles[slice.file.path] = pointer({ oid: slice.file.sha256, size: slice.file.bytes })
  const manifest = Object.keys(snapshotFiles)
    .sort()
    .map((name) => ResearchTree.describe(name, Buffer.from(snapshotFiles[name])))
  const treeId = (bytes: Buffer) =>
    createHash('sha1')
      .update('tree ' + bytes.length + '\0')
      .update(bytes)
      .digest()
  const raw = Buffer.concat(
    manifest.flatMap(({ path, blob, lfs }) => {
      const oid = Buffer.from(blob, 'hex')
      if (!lfs) return [Buffer.from('100644 ' + path + '\0'), oid]
      // The shared slice is the only file in data/.
      const data = Buffer.concat([Buffer.from('100644 ' + path.slice(5) + '\0'), oid])
      return [Buffer.from('40000 data\0'), treeId(data)]
    })
  )
  const tree = treeId(raw).toString('hex')
  const author = 'Tester <fixture@example.net> 1700000000 +0000'
  const commit = [
    'tree ' + tree,
    ...(base === null ? [] : ['parent ' + base]),
    'author ' + author,
    'committer ' + author,
    '',
    'Test',
    '',
  ].join('\n')
  const tip = createHash('sha1')
    .update('commit ' + commit.length + '\0')
    .update(commit)
    .digest('hex')
  const push = { attempt, generation: 1, base, tip, key, complete }
  const input = {
    ...push,
    filePolicy: researchPolicy,
    manifest,
    files,
    available: [],
  }
  return { input, push: { ...push, snapshot: { commit, files: snapshotFiles } } }
}

// Keep commit order opposite to parent priority so a plain sort cannot pass.
// Choose the fixture pair before sending either proposal to the app.
export function competingSources({
  attempt,
  slice,
  published,
}: {
  attempt: string
  slice: Awaited<ReturnType<BeyondPilot['readySlice']>>
  published: string
}) {
  const pair = Array.from({ length: 64 })
    .values()
    .map(() => {
      const first = makeScreening({ attempt, base: slice.data.tip, slice })
      const second = makeScreening({ attempt, base: first.push.tip, slice, citation: published })
      return { first, second }
    })
    .find(({ first, second }) => first.push.tip < second.push.tip)
  if (!pair) throw new Error('Could not construct ordered screening fixtures')
  return pair
}

export async function prepare(
  f: BeyondPilot,
  token: string,
  attempt: string,
  base: string | null = null,
  complete = false,
  citation?: string
) {
  const { input, push } = makeScreening({ attempt, base, complete, citation })
  const transfer = await f.request(api + '/transfers', token, input)
  transfer.assertStatus(200)
  await f.finishTransfer(token, transfer.body().id)
  return push
}

export async function pendingAfterPublication(f: BeyondPilot, editor: TestEditor) {
  const pushes = api + '/pushes'
  const { token } = await f.user()
  const sol = await editor.join('screening')
  const astra = await editor.join()
  const attempt = await f.start(token)
  const first = await prepare(f, token, attempt.id)
  const queued = await f.request(pushes, token, first)
  queued.assertStatus(202)
  const firstReview = await f.request(reservations, sol, { task: 'screening' })
  firstReview.assertStatus(201)
  f.repo.promote = async (repo, push) => {
    f.repo.refs.set(repo + '/' + push.ref, push.oid)
  }
  const published = await f.request(submit(firstReview.body().id), sol, { decision: 'approve' })
  published.assertStatus(200)
  const second = await prepare(f, token, attempt.id, first.tip, true)
  const waiting = await f.request(pushes, token, second)
  waiting.assertBodyContains({ state: 'pending' })

  return { sol, astra, tip: second.tip }
}
