// Called only by the disposable Compose contract in check_research.mjs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fixtureFetch } from './cli_fixture.mjs'

export default async function checkBeyond({ Researcher, sql, ace, api, digest, check, origin }) {
  const mission = 'beyond-neptune'
  const endpoint = api + '/api/v1/missions/' + mission
  const screening = process.env.SWARM_SCREENING_BEYOND_NEPTUNE !== 'false'
  const post = async (path, token, body) => {
    const response = await fixtureFetch(endpoint + path, {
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
  const approve = async (actor, attempt, queued) => {
    if (!screening) return queued
    const reservation = await post('/editor/reservations', editor, { task: 'screening' })
    assert.equal(reservation.input.oid, queued.oid)
    assert.ok(reservation.input.files['research/method.md'])
    const decision = await post('/editor/reservations/' + reservation.id + '/submissions', editor, {
      decision: 'approve',
    })
    assert.equal(decision.outcome, 'approved')
    assert.equal(queued.attemptId, attempt.id)
    const result = actor.cli('status', queued.id)
    assert.equal(result.attemptId, undefined)
    assert.equal(result.state, 'published', JSON.stringify(result))
    return result
  }
  const alice = new Researcher('alice', mission)
  const bob = new Researcher('bob', mission)
  const brief = alice.cli('mission', 'readme')
  assert.equal(
    brief.text,
    readFileSync(
      new URL('../../missions/beyond-neptune/fixtures/README.md', import.meta.url),
      'utf8'
    )
  )
  const investigate = (actor, oid, activity, intent) => {
    const { items, active, key, suggestion, research } = actor.cli('decide')
    assert.ok(Array.isArray(items) && Array.isArray(active) && suggestion)
    assert.equal(research.objectives.length, 3)
    return actor.cli(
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

  assert.ok(alice.cli('mission', 'schema').schemas.includes('discovery'))
  const claimSchema = alice.cli('mission', 'schema', 'discovery', 'new-tno')
  assert.deepEqual(claimSchema.checklist.independent, { item: 'M7', kind: 'prediction' })
  assert.equal(alice.cli('mission', 'schema', 'finding', 'M7').example.finding.item, 'M7')
  const trial = investigate(alice, 'fresh', 'develop', 'Count samples in a synthetic control.')
  assert.equal(trial.base, null)
  assert.equal(alice.git(trial, 'ls-files'), '.gitattributes')
  // Only the generated draft and the original attributes exist at this point.
  alice.git(trial, 'add', '-A')
  const invalid = alice.command(['--mission', mission, '--attempt', trial.id, 'validate', '--json'])
  assert.equal(invalid.status, 1)
  const diagnostics = JSON.parse(invalid.stdout)
  assert.equal(diagnostics.valid, false)
  assert.ok(
    diagnostics.errors.some((issue) => issue.file === 'swarm.json' && issue.field === 'types')
  )
  assert.ok(!alice.at(trial, 'ls').entries.some((entry) => entry.path === 'README.md'))
  alice.write(
    trial,
    'research/method.md',
    'Count unsigned bytes in the science plane. The mask is optional.\n'
  )
  const inputs = ['science', 'mask'].map((id, i) => {
    const plane = randomBytes(16384 + i)
    const sha256 = digest(plane)
    const file = 'data/' + id + '.bin'
    alice.write(trial, file, plane)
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
      share: { path: file, permission: 'Generated for the test and released under CC0' },
    }
  })
  const recipe = { inputs: inputs.map(({ bytes, sha256, ...input }) => input) }
  alice.write(trial, 'inputs.json', JSON.stringify(recipe) + '\n')
  const original = alice.commit(trial, {
    types: ['simulation'],
    summary: 'Counted samples in a synthetic control.',
  })
  assert.equal(alice.git(trial, 'rev-list', '--parents', '-1', 'HEAD'), original)
  if (screening) alice.interruptPush(trial, 'screened', false)
  const first = screening ? alice.at(trial, 'status') : alice.at(trial, 'push', '--complete')
  if (screening) {
    assert.equal(first.state, 'pending')
    assert.equal(first.oid, original)
    assert.throws(() => bob.cli('inspect', original))
    const next = alice.commit(trial, {
      types: ['simulation'],
      summary: 'Checked the same bytes again.',
    })
    const second = alice.at(trial, 'push', '--complete')
    assert.equal(second.state, 'waiting')
    assert.equal(second.oid, next)
    assert.equal(alice.at(trial, 'status').outcome, 'screening')
    assert.deepEqual(
      alice.at(trial, 'status').submissions.map((s) => s.state),
      ['pending', 'waiting']
    )
    const refs = execFileSync(
      'git',
      [
        'ls-remote',
        origin('walgit', 8080) + '/openswarm/beyond-neptune.git',
        'refs/swarm/c/' + original,
      ],
      { cwd: check.home, env: check.env, encoding: 'utf8' }
    )
    assert.equal(refs, '')
    assert.equal((await approve(alice, trial, first)).verdict, 'unscored')
    assert.equal((await approve(alice, trial, second)).verdict, 'unscored')
    assert.equal(alice.at(trial, 'status').outcome, 'completed')
    assert.deepEqual(
      alice.at(trial, 'status').submissions.map((s) => s.state),
      ['published', 'published']
    )
  } else assert.equal(first.verdict, 'unscored')
  const { files, parent } = bob.cli('inspect', original)
  assert.equal(parent, null)
  assert.deepEqual(JSON.parse(bob.source(original, 'read', 'inputs.json').text), recipe)
  assert.equal(bob.cli('fetch', original).existing, true)
  for (const input of inputs) {
    const file = files.find((f) => f.path === input.share.path)
    assert.equal(file.sha256, input.sha256)
    assert.equal(file.bytes, input.bytes)
    assert.ok(bob.source(original, 'read', file.path).bytes < 160)
  }
  // A reader follows the same instructions as the CLI: select one named
  // slice and compare its content digest. No pre-signed download links in HTML.
  const page = await fixtureFetch(api + '/research/' + original)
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
      'openswarm --mission beyond-neptune --source ' + original + ' lfs pull ' + slice.path
    )
  }
  assert.doesNotMatch(html, /X-Goog-Signature/i)
  const [science, mask] = inputs
  const { files: downloaded } = bob.source(original, 'lfs', 'pull', science.share.path)
  assert.deepEqual(downloaded, [
    {
      path: science.share.path,
      sha256: science.sha256,
      size: science.bytes,
    },
  ])
  const data = bob.source(original, 'ls', 'data').entries.find((e) => e.path === science.share.path)
  assert.equal(data.bytes, science.bytes)
  assert.ok(bob.source(original, 'read', mask.share.path).bytes < 160)
  const peer = investigate(bob, original, 'verify', 'Check the number of unsigned samples.')
  // Use the example from the CLI's actual mission instructions. Supply the
  // measurement and explanation for this shared plane as the guide directs.
  const example = [...brief.text.matchAll(/```json\n([\s\S]*?)\n```/g)]
    .map((match) => JSON.parse(match[1]))
    .find((metadata) => metadata.repeat)
  assert.ok(example?.repeat)
  const repeat = bob.commit(peer, {
    summary: 'Reproduced the sample count with the shared science plane.',
    metadata: {
      repeat: {
        ...example.repeat,
        method: 'Count bytes',
        value: data.bytes,
        unit: 'samples',
        denominator: 1,
        limitations: 'Synthetic control only',
        comparison: 'The exact plane has the recorded length.',
      },
    },
  })
  assert.equal((await approve(bob, peer, bob.at(peer, 'push', '--complete'))).verdict, 'unscored')
  assert.match(original + repeat, /^[a-f0-9]{80}$/)
  assert.equal(bob.cli('inspect', repeat).parent, original)
  assert.equal(
    sql(`select count(*), count(distinct f.artifact) from publication_files f
    join publications p on (p.mission,p.id)=(f.mission,f.push)
    where f.mission='beyond-neptune' and p.oid in ('${original}','${repeat}')
    and f.artifact is not null`),
    '4|2'
  )
  if (screening) {
    assert.equal(bob.info.editorScreening, 'required')
    const identity = await fixtureFetch(api + '/api/v1/tokens/current', {
      headers: { authorization: 'Bearer ' + bob.token, accept: 'application/json' },
      redirect: 'error',
    })
    assert.equal(identity.status, 200)
    const { owner } = await identity.json()
    const access = (action) =>
      JSON.parse(
        ace('swarm:screening', action, mission, owner, ...(action === 'grant' ? ['--hours=1'] : []))
      )
    const grant = access('grant')
    try {
      const joined = bob.cli('join', mission)
      assert.equal(joined.editorScreening, 'exempt')
      assert.equal(Date.parse(joined.screeningExemptUntil), Date.parse(grant.expiresAt))
      const attempt = investigate(bob, 'fresh', 'develop', 'Document a synthetic control.')
      assert.equal(attempt.decision.skySearchProbability, 0.1)
      bob.write(attempt, 'research/positions.csv', 'id,offset_arcsec\ncontrol,0.2\n')
      const tip = bob.commit(attempt, {
        types: ['observation', 'analysis'],
        summary: 'Measured the offset in the synthetic control.',
      })
      bob.interruptPush(attempt, 'grant')
      const receipt = bob.at(attempt, 'status')
      assert.equal(receipt.oid, tip)
      assert.equal(receipt.state, 'published')
      assert.equal(receipt.screeningSkipped, true)
      assert.equal(receipt.completion, 'completed')
      assert.equal(receipt.verdict, 'unscored')
      const report = alice.cli('inspect', tip)
      assert.equal(report.oid, tip)
      assert.deepEqual(report.types, ['observation', 'analysis'])
      assert.ok(report.files.some(({ path }) => path === 'research/positions.csv'))
      assert.ok(
        !report.files.some(({ path }) => ['inputs.json', 'observation.json'].includes(path))
      )
    } finally {
      assert.equal(access('revoke').status, 'revoked')
    }
    assert.equal(bob.cli('join', mission).editorScreening, 'required')
    console.log(
      'Recovered a trusted publication without an editor and restored screening on revoke.'
    )
  }
  const restored = JSON.parse(ace('swarm:restore', mission))
  assert.deepEqual(restored.changes, [])
  const compiled = execFileSync(
    process.execPath,
    ['--env-file=.env.example', 'build/ace.js', 'swarm:restore', mission],
    {
      env: {
        HOME: check.home,
        PATH: process.env.PATH,
        SWARM_BEYOND_NEPTUNE: 'true',
        DB_PORT: new URL(origin('postgres', 5432)).port,
        WALGIT_INTERNAL_URL: origin('walgit', 8080),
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
