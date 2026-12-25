import { createHash, randomUUID } from 'node:crypto'
import ResearchTree, { researchPolicy, attributes } from '#lib/research_tree'
import type BeyondPilot from '#tests/helpers/beyond'
import { api, seed } from '#tests/helpers/beyond'
import type TestEditor from '#tests/helpers/editor'
import { reservations } from '#tests/helpers/editor'

export const submit = (id: string) => reservations + '/' + id + '/submissions'

export async function prepare(
  f: BeyondPilot,
  token: string,
  attempt: string,
  base = seed,
  complete = false,
  citation?: string
) {
  const key = randomUUID()
  const files = {
    'swarm.json':
      JSON.stringify({
        v: 1,
        scope: 'icy-bodies',
        kind: 'failure',
        links: citation
          ? [{ relation: 'builds_on', target: citation, why: 'Check a prior assumption.' }]
          : [],
        summary: 'The control yielded no detections. ' + key,
      }) + '\n',
  }
  const snapshotFiles = { '.gitattributes': attributes, ...files }
  const manifest = Object.entries(snapshotFiles).map(([name, value]) =>
    ResearchTree.describe(name, Buffer.from(value))
  )
  const raw = Buffer.concat(
    manifest.flatMap((e) => [Buffer.from('100644 ' + e.path + '\0'), Buffer.from(e.blob, 'hex')])
  )
  const tree = createHash('sha1')
    .update('tree ' + raw.length + '\0')
    .update(raw)
    .digest('hex')
  const author = 'Tester <fixture@example.net> 1700000000 +0000'
  const commit = [
    'tree ' + tree,
    'parent ' + base,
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
  const transfer = await f.request(api + '/transfers', token, {
    ...push,
    filePolicy: researchPolicy,
    manifest,
    files,
    available: [],
  })
  transfer.assertStatus(200)
  await f.finishTransfer(token, transfer.body().id)
  return { ...push, snapshot: { commit, files: snapshotFiles } }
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
