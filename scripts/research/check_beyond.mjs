// Called only by the disposable Compose contract in check_research.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export default async function checkBeyond({
  Researcher,
  sql,
  ace,
  api,
  digest,
  sandbox,
  contents,
  parse,
  origin,
}) {
  const mission = 'beyond-neptune'
  const endpoint = api + '/api/v1/missions/' + mission
  const screening = process.env.SWARM_SCREENING_BEYOND_NEPTUNE !== 'false'
  const post = async (path, token, body) => {
    const response = await fetch(endpoint + path, {
      method: 'POST',
      headers: {
        'authorization': 'Bearer ' + token,
        'content-type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify(body),
    })
    assert.ok(response.ok, path + ' failed with ' + response.status)
    return response.json()
  }
  const editor = screening
    ? (await post('/editors', process.env.SWARM_SCREENING_TOKEN_BEYOND_NEPTUNE, {})).token
    : null
  const approve = async (actor, dir, queued) => {
    if (!screening) return queued
    const reservation = await post('/editor/reservations', editor, { task: 'screening' })
    assert.equal(reservation.input.oid, queued.oid)
    assert.ok(reservation.input.files['research/method.md'])
    const decision = await post('/editor/reservations/' + reservation.id + '/submissions', editor, {
      decision: 'approve',
    })
    assert.equal(decision.outcome, 'approved')
    const result = actor.cli(dir, 'status', queued.id)
    assert.equal(result.state, 'published', JSON.stringify(result))
    return result
  }
  const alice = new Researcher('alice', mission)
  const bob = new Researcher('bob', mission)
  const investigate = (actor, oid, activity, intent) => {
    const { items, active, key, suggestion, research } = actor.cli(actor.root.path, 'decide')
    assert.ok(Array.isArray(items) && Array.isArray(active) && suggestion)
    assert.equal(research.objectives.length, 3)
    return actor.cli(
      actor.root.path,
      'start',
      oid,
      '--key',
      key,
      '--scope',
      'icy-bodies',
      '--activity',
      activity,
      '--intent',
      intent,
      '--reason',
      'Exercise the disposable storage contract.'
    )
  }

  assert.deepEqual(alice.git(alice.root.path, 'ls-tree', '--name-only', 'HEAD').split('\n'), [
    '.gitattributes',
    'README.md',
  ])
  const { path } = investigate(
    alice,
    alice.root.seed,
    'develop',
    'Count samples in a synthetic control.'
  )
  mkdirSync(join(path, 'research'))
  writeFileSync(
    join(path, 'research/method.md'),
    'Count unsigned bytes in the science plane. The mask is optional.\n'
  )
  mkdirSync(join(path, 'data'))
  const inputs = ['science', 'mask'].map((id, i) => {
    const plane = randomBytes(16384 + i)
    const sha256 = digest(plane)
    const file = 'data/' + id + '.bin'
    writeFileSync(join(path, file), plane)
    return {
      id,
      source: 'synthetic',
      release: 'A',
      product: id,
      planes: [id],
      selection: 'Whole plane',
      transform: 'none',
      tool: 'node randomBytes',
      bytes: plane.length,
      sha256,
      attribution: 'OpenSwarm contract',
      terms: 'CC0',
      share: { path: file, sha256, permission: 'Generated for the test and released under CC0' },
    }
  })
  writeFileSync(join(path, 'inputs.json'), JSON.stringify({ inputs }) + '\n')
  const original = alice.commit(path, { summary: 'Counted samples in a synthetic control.' })
  if (screening) alice.interrupt(path, 'screened', ['push', '--json'])
  const first = screening ? alice.cli(path, 'status') : alice.cli(path, 'push', '--complete')
  if (screening) {
    assert.equal(first.state, 'pending')
    assert.equal(first.oid, original)
    assert.throws(() => bob.cli(bob.root.path, 'inspect', original))
    const next = alice.commit(path, { summary: 'Checked the same bytes again.' })
    const second = alice.cli(path, 'push', '--complete')
    assert.equal(second.state, 'waiting')
    assert.equal(second.oid, next)
    assert.equal(alice.git(path, 'rev-parse', 'HEAD'), next)
    assert.equal(alice.cli(path, 'status').outcome, 'screening')
    assert.deepEqual(
      alice.cli(path, 'status').submissions.map((s) => s.state),
      ['pending', 'waiting']
    )
    assert.equal(alice.git(path, 'ls-remote', 'origin', 'refs/swarm/c/' + original), '')
    assert.equal((await approve(alice, path, first)).verdict, 'unscored')
    assert.equal((await approve(alice, path, second)).verdict, 'unscored')
    assert.equal(alice.cli(path, 'status').outcome, 'completed')
    assert.deepEqual(
      alice.cli(path, 'status').submissions.map((s) => s.state),
      ['published', 'published']
    )
  } else assert.equal(first.verdict, 'unscored')
  const { files } = bob.cli(bob.root.path, 'inspect', original)
  const check = bob.cli(bob.root.path, 'fetch', original, '--dir', join(sandbox, 'read-slice')).path
  assert.deepEqual(parse(check, 'inputs.json'), { inputs })
  for (const input of inputs) {
    const file = files.find((f) => f.path === input.share.path)
    assert.equal(file.sha256, input.sha256)
    assert.equal(file.bytes, input.bytes)
    assert.ok(contents(check, file.path).length < 160)
  }
  // A reader follows the same instructions as the CLI: select one named
  // slice and compare its content digest. No pre-signed download links in HTML.
  const page = await fetch(api + '/m/beyond-neptune/research/' + original)
  assert.equal(page.status, 200)
  const html = await page.text()
  const embedded = html.match(/<script data-page="app" type="application\/json">([^<]+)<\/script>/)
  assert.ok(embedded)
  const { slices } = JSON.parse(embedded[1]).props.data.page.entry
  assert.equal(slices.length, inputs.length)
  for (const input of inputs) {
    const slice = slices.find((s) => s.path === input.share.path)
    assert.equal(slice.sha256, input.sha256)
    assert.equal(slice.size.raw, input.bytes)
    assert.equal(slice.size.label, input.bytes.toLocaleString('en-US') + ' bytes')
    assert.equal(
      slice.command,
      'git lfs pull --include="' + slice.path + '"\nshasum -a 256 "' + slice.path + '"'
    )
  }
  assert.doesNotMatch(html, /X-Goog-Signature/i)
  const [science, mask] = inputs
  bob.git(check, 'lfs', 'pull', '--include=' + science.share.path)
  const data = contents(check, science.share.path)
  assert.equal(digest(data), science.sha256)
  assert.ok(contents(check, mask.share.path).length < 160)
  const peer = investigate(bob, original, 'verify', 'Check the number of unsigned samples.')
  const repeat = bob.commit(peer.path, {
    summary: 'Reproduced the sample count with the shared science plane.',
    metadata: {
      repeat: {
        method: 'Count bytes',
        value: data.length,
        unit: 'samples',
        denominator: 1,
        uncertainty: 'Exact',
        controls: 'passed',
        limitations: 'Synthetic control only',
        access: 'shared',
        outcome: 'agrees',
        comparison: 'The exact plane has the recorded length.',
      },
    },
  })
  assert.equal(
    (await approve(bob, peer.path, bob.cli(peer.path, 'push', '--complete'))).verdict,
    'unscored'
  )
  assert.match(original + repeat, /^[a-f0-9]{80}$/)
  assert.equal(
    sql(`select count(*), count(distinct f.artifact) from publication_files f
    join publications p on (p.mission,p.id)=(f.mission,f.push)
    where f.mission='beyond-neptune' and p.oid in ('${original}','${repeat}')
    and f.artifact is not null`),
    '4|2'
  )
  const restored = JSON.parse(ace('swarm:restore', mission))
  assert.deepEqual(restored.changes, [])
  const compiled = execFileSync(
    process.execPath,
    ['--env-file=.env.example', 'build/ace.js', 'swarm:restore', mission],
    {
      env: {
        HOME: sandbox,
        PATH: process.env.PATH,
        SWARM_BEYOND_NEPTUNE: 'true',
        DB_PORT: new URL(origin('postgres', 5432)).port,
        WALGIT_INTERNAL_URL: new URL(alice.git(alice.root.path, 'remote', 'get-url', 'origin'))
          .origin,
        SWARM_ARTIFACT_EMULATOR: origin('gcs', 4443),
        APP_KEY: randomBytes(32).toString('base64url'),
      },
      encoding: 'utf8',
      timeout: 120000,
    }
  )
  // Replay remains available in a compiled build with sharing switched off.
  assert.deepEqual(JSON.parse(compiled), restored)
  console.log('Restored Beyond Neptune after a selective pull, exact repeat and byte reuse.')
}
