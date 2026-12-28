// Run after check_pilot.mjs on the same disposable local stack. The only
// database we damage and repair is a newly restored, uniquely named copy.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chromium } from 'playwright'

assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^openswarm-check-[a-z0-9-]+$/)
const args = ['compose', '--profile', 'full']
const compose = (...cmd) =>
  execFileSync('docker', [...args, ...cmd], { encoding: 'utf8', timeout: 120000 }).trim()
assert.equal(compose('port', 'app', '3333'), '127.0.0.1:3333')
assert.equal(compose('port', 'postgres', '5432'), '127.0.0.1:55432')
const copy = 'restore_' + randomBytes(10).toString('hex') + '_test'
const pg = (...cmd) => compose('exec', '-T', 'postgres', ...cmd)
const query = (database, sql) =>
  pg('psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'openswarm', '-d', database, '-Atc', sql)
const failure = query(
  'openswarm',
  `SELECT c.oid FROM contributions c JOIN owners o ON o.id=c.owner
  WHERE c.mission='tracklets' AND c.kind='failure' AND c.visible AND o.handle='alice'
  AND NOT EXISTS (SELECT 1 FROM mission_suspensions s WHERE s.mission=c.mission AND s.owner=o.id)
  AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.mission=c.mission AND a.owner=o.id AND a.outcome='active')
  ORDER BY c.created_at LIMIT 1`
)
assert.match(failure, /^[a-f0-9]{40}$/, 'Run the native publication scenario first')

// Obtain a genuine short-lived moderator grant without touching the keychain.
async function request(path, body, token) {
  const res = await fetch('http://127.0.0.1:3333/api/v1' + path, {
    method: body ? 'POST' : 'DELETE',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
    headers: {
      'content-type': 'application/json',
      'accept': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  })
  assert.equal(res.status, 200, path)
  return res.json()
}
async function authorize() {
  const verifier = randomBytes(32).toString('hex')
  const challenge = createHash('sha256').update(verifier).digest('hex')
  const { path } = await request('/devices', { challenge })
  assert.equal(path, '/authorize/' + challenge)
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(15000)
    await page.goto('http://127.0.0.1:3333' + path)
    await page.getByLabel('Email', { exact: true }).fill('dana@example.invalid')
    await page.getByLabel('Password', { exact: true }).fill('local-demo-only')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByText(challenge.slice(0, 8), { exact: true }).waitFor()
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Approve device', exact: true }).click()
    await page.getByRole('heading', { name: 'Device approved', exact: true }).waitFor()
  } finally {
    await browser.close()
  }
  const { token } = await request('/tokens', { verifier })
  assert.ok(token)
  return token
}

function restore(database, mission, { apply = false, drift = false } = {}) {
  if (apply) assert.equal(database, copy)
  const result = spawnSync(
    'docker',
    [
      ...args,
      'exec',
      '-T',
      '-e',
      'DB_DATABASE=' + database,
      'app',
      'node',
      'ace',
      'swarm:restore',
      mission,
      ...(apply ? ['--apply'] : []),
    ],
    { encoding: 'utf8', timeout: 120000 }
  )
  assert.equal(result.status, drift ? 1 : 0, 'Unexpected restore exit code for ' + mission)
  const report = JSON.parse(result.stdout)
  assert.equal(report.mission, mission)
  assert.ok(report.verified > 0)
  return report
}

pg('createdb', '-U', 'openswarm', copy)
try {
  const token = await authorize()
  const policy = (action, subject) =>
    request(
      '/missions/tracklets/moderations',
      { ...subject, action, reason: 'Local recovery drill' },
      token
    )
  const account = { handle: 'alice' }
  const record = { oid: failure }
  let baseline
  try {
    await policy('restrict', record)
    try {
      await policy('suspend', account)
      try {
        baseline = restore('openswarm', 'tracklets')
        assert.deepEqual(baseline.changes, [])
        // The dump never leaves the PostgreSQL container.
        pg(
          'sh',
          '-ec',
          'pg_dump -Fc -U openswarm openswarm | pg_restore --exit-on-error -U openswarm -d "$1"',
          'restore',
          copy
        )
      } finally {
        await policy('reinstate', account)
      }
    } finally {
      await policy('restore', record)
    }
  } finally {
    await request('/tokens/current', undefined, token)
  }
  assert.deepEqual(restore(copy, 'tracklets'), baseline)
  const mosaic = restore(copy, 'mosaic')
  assert.deepEqual(mosaic.changes, [])
  const research = process.env.SWARM_RESEARCH === 'true' ? restore(copy, 'neptune') : null
  if (research) assert.deepEqual(research.changes, [])
  const beyond =
    compose('exec', '-T', 'app', 'printenv', 'SWARM_BEYOND_NEPTUNE') === 'true' &&
    compose('exec', '-T', 'app', 'printenv', 'SWARM_BEYOND_SHARING') === 'true'
      ? restore(copy, 'beyond-neptune')
      : null
  if (beyond) assert.deepEqual(beyond.changes, [])
  const history = () =>
    query(
      copy,
      `SELECT
    (SELECT md5(jsonb_agg(jsonb_build_array(id,workspace_id) ORDER BY id)::text) FROM owners),
    (SELECT md5(jsonb_agg(e ORDER BY e.id)::text) FROM evaluations e),
    (SELECT md5(jsonb_agg(m ORDER BY m.id)::text) FROM moderation_events m),
    (SELECT md5(jsonb_agg(p ORDER BY p.id)::text) FROM publications p),
    (SELECT md5(jsonb_agg(f ORDER BY f.mission,f.push,f.path)::text) FROM publication_files f),
    (SELECT md5(jsonb_agg(e ORDER BY e.mission,e.seq)::text) FROM mission_events e WHERE e.type='completed'),
    (SELECT md5(jsonb_agg(s ORDER BY s.mission,s.id)::text) FROM attempts s)`
    )
  const before = history()
  query(
    copy,
    `BEGIN;
    DELETE FROM mission_suspensions WHERE mission='tracklets';
    DELETE FROM edges WHERE mission='tracklets';
    DELETE FROM tracks WHERE mission='tracklets';
    UPDATE contributions SET summary='Damaged', visible=true WHERE mission='tracklets';
    COMMIT;`
  )
  const dry = restore(copy, 'tracklets', { drift: true })
  assert.deepEqual(dry.changes.sort(), ['contributions', 'edges', 'ranking', 'suspensions'])
  assert.equal(dry.applied, false)
  const repaired = restore(copy, 'tracklets', { apply: true })
  assert.equal(repaired.applied, true)
  assert.deepEqual(repaired.before, dry.before)
  assert.deepEqual(repaired.after, baseline.before)
  if (research) {
    // Simulate losing the branch graph and the progress index. The independent
    // file references and the signed publications must survive repair intact.
    query(
      copy,
      `BEGIN;
      DELETE FROM edges WHERE mission='neptune';
      DELETE FROM neptune_matches WHERE mission='neptune';
      UPDATE contributions SET branch=NULL WHERE mission='neptune';
      COMMIT;`
    )
    const drift = restore(copy, 'neptune', { drift: true })
    assert.deepEqual(drift.changes.sort(), ['contributions', 'edges', 'ranking'])
    const fixed = restore(copy, 'neptune', { apply: true })
    assert.equal(fixed.applied, true)
    assert.deepEqual(fixed.before, drift.before)
    assert.deepEqual(fixed.after, research.before)
    assert.deepEqual(restore(copy, 'neptune'), research)
  }
  assert.deepEqual(restore(copy, 'tracklets'), baseline)
  if (beyond) {
    query(copy, "DELETE FROM beyond_reports WHERE mission='beyond-neptune'")
    const drift = restore(copy, 'beyond-neptune', { drift: true })
    assert.deepEqual(drift.changes, ['ranking'])
    const fixed = restore(copy, 'beyond-neptune', { apply: true })
    assert.equal(fixed.applied, true)
    assert.deepEqual(fixed.after, beyond.before)
    assert.deepEqual(restore(copy, 'beyond-neptune'), beyond)
  }
  assert.deepEqual(restore(copy, 'mosaic'), mosaic)
  assert.equal(history(), before)
  console.log(
    'Restored PostgreSQL copy and verified projections, moderation and retention across ' +
      (2 + Number(Boolean(research)) + Number(Boolean(beyond))) +
      ' missions'
  )
} finally {
  pg('dropdb', '-U', 'openswarm', copy)
}
