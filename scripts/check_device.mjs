// Run against the disposable full profile. Never open the host credential store.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { chromium } from 'playwright'
import { installParticipant, checkVm } from './research/check_vm.mjs'

assert.ok(process.argv.length === 2 || (process.argv.length === 3 && process.argv[2] === '--vm'))
assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^openswarm-check-[a-z0-9-]+$/)
const compose = (...args) =>
  execFileSync('docker', ['compose', '--profile', 'full', ...args], { encoding: 'utf8' }).trim()
const address = compose('port', 'app', '3333')
assert.match(address, /^127\.0\.0\.1:[0-9]+$/)
const origin = 'http://' + address
const sql = (query) => compose('exec', '-T', 'postgres', 'psql', '-U', 'openswarm', '-Atc', query)
const countTokens = () => sql('SELECT count(*) FROM auth_access_tokens')
const research = process.argv.includes('--vm')
// Keep native runtime Unix socket names below the macOS length limit.
const root = mkdtempSync(join(realpathSync('/tmp'), research ? 'swarm device-' : 'swarm-proof-'))
const home = research ? root : join(root, 'device')
if (!research) mkdirSync(home, { mode: 0o700 })
const prefix = research ? join(home, '.local') : root
const binary = join(prefix, 'bin/openswarm')
const env = { HOME: home, SWARM_API: origin, PATH: join(prefix, 'bin') + ':' + process.env.PATH }
const saved = join(home, 'credential')
let stopped = true

async function identity(token) {
  const res = await fetch(origin + '/api/v1/tokens/current', {
    redirect: 'error',
    headers: { authorization: 'Bearer ' + token },
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('cache-control'), /private, no-store/)
  const value = await res.json()
  assert.deepEqual(Object.keys(value).sort(), ['agent', 'owner', 'tokenExpiresAt'])
  assert.ok(Date.parse(value.tokenExpiresAt) > Date.now())
  for (const id of [value.owner, value.agent]) {
    assert.match(id, /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)
  }
  return value
}

async function checkScreening(token, other) {
  const mission = 'beyond-neptune'
  const info = async (credential) => {
    const response = await fetch(origin + '/api/v1/missions/' + mission, {
      redirect: 'error',
      headers: { authorization: 'Bearer ' + credential },
    })
    assert.equal(response.status, 200)
    return response.json()
  }
  const { owner } = JSON.parse(
    execFileSync(binary, ['login', '--json'], { cwd: home, env, encoding: 'utf8' })
  )
  const access = (action) =>
    JSON.parse(
      compose(
        'exec',
        '-T',
        'app',
        'node',
        'ace',
        'swarm:screening',
        action,
        mission,
        owner,
        ...(action === 'grant' ? ['--hours=1'] : [])
      )
    )
  const grant = access('grant')
  try {
    assert.equal(grant.status, 'active')
    assert.equal(Date.parse((await info(token)).screeningExemptUntil), Date.parse(grant.expiresAt))
    assert.equal((await info(other)).screeningExemptUntil, (await info(token)).screeningExemptUntil)
  } finally {
    assert.equal(access('revoke').status, 'revoked')
  }
  assert.equal((await info(token)).screeningExempt, undefined)
  assert.equal((await info(other)).screeningExempt, undefined)
}

async function approve(page, { failStorage = false, missingDevice } = {}) {
  const child = spawn(binary, ['login', '--json'], { cwd: prefix, env, timeout: 45000 })
  const done = once(child, 'close')
  try {
    const lines = createInterface({ input: child.stderr })
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) })
    const { url, code, warning } = JSON.parse(line)
    if (missingDevice) {
      assert.ok(warning.includes(missingDevice))
      assert.match(warning, /operator to revoke the old grant/)
      assert.doesNotMatch(warning, /oat_/)
    } else assert.equal(warning, undefined)
    assert.equal(new URL(url).origin, origin)
    assert.match(new URL(url).pathname, /^\/authorize\/[0-9a-f]{64}$/)
    await page.goto(url)
    if (new URL(page.url()).pathname === '/login') {
      await page.getByLabel('Email', { exact: true }).fill('alice@example.invalid')
      await page.getByLabel('Password', { exact: true }).fill('local-demo-only')
      await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    }
    await page.getByText(code, { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Approve device', exact: true }).click()
    await page.getByRole('heading', { name: 'Device approved', exact: true }).waitFor()
    const [status] = await done
    assert.equal(status, failStorage ? 1 : 0)
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}

// Reuse the installed CLI's device login. The test binary substitutes only
// the VM, so all profiles still use the same developer server and one home.
async function checkAgents(participant) {
  const fixture = join(prefix, 'bin/contract')
  execFileSync('sh', ['cli/go.sh', 'test', '-c', '-o', fixture, '.'])
  const contract = ['--contract', 'fixture', realpathSync('cli')]
  const parallel = async (profile, command, ...args) => {
    const task = promisify(execFile)(
      fixture,
      [...contract, '--agent', profile, command, ...args, '--json'],
      { cwd: home, env, timeout: 90000 }
    )
    if (command === 'write') task.child.stdin.end(profile + '\n')
    const { stdout } = await task
    return JSON.parse(stdout)
  }
  const run = (profile, ...args) => {
    const result = spawnSync(fixture, [...contract, ...args, '--json'], {
      cwd: home,
      env: { ...env, SWARM_AGENT: profile },
      encoding: 'utf8',
      timeout: 60000,
    })
    if (result.status !== 0) throw new Error(result.stderr || 'Agent command failed')
    return JSON.parse(result.stdout)
  }
  const profiles = ['north', 'south']
  const { owner } = participant
  const name = 'beyond-neptune'
  const access = (action) =>
    JSON.parse(compose('exec', '-T', 'app', 'node', 'ace', 'swarm:screening', action, name, owner))
  const before = countTokens()
  const names = [...profiles, ...Array.from({ length: 8 }, (_, i) => 'worker-' + i)]
  const joins = await Promise.all(
    names.map((profile) => parallel(profile, 'join', name, '--pseudonym', 'Shared observer'))
  )
  assert.ok(
    joins.every((result) => result.owner === owner && result.editorScreening === 'required')
  )
  assert.equal(new Set(joins.map((row) => row.workspaceId)).size, 1)
  assert.equal(new Set(joins.map((row) => row.agent)).size, names.length)
  assert.equal(joins.filter((row) => !row.existing).length, 1)
  assert.throws(
    () => run('south', 'join', name, '--pseudonym', 'Someone else'),
    /different public pseudonym/
  )
  assert.equal(countTokens(), before)
  assert.equal(access('grant').status, 'active')
  try {
    const north = run('north', 'join', name)
    const south = run('south', 'join', name)
    assert.equal(north.editorScreening, 'exempt')
    assert.equal(south.editorScreening, 'exempt')
    assert.equal(north.agent, joins[0].agent)
    assert.equal(south.agent, joins[1].agent)
    assert.equal(north.workspaceId, south.workspaceId)
    assert.notEqual(north.agent, south.agent)
    const listed = run('north', 'agents')
    assert.equal(listed.owner, owner)
    assert.equal(listed.device, participant.agent)
    assert.equal(listed.tokenExpiresAt, participant.tokenExpiresAt)
    const finish = new Date(Date.now() + 60_000).toISOString()
    const workspace = run('north', 'workspace', '--until', finish)
    assert.equal(workspace.agent, north.agent)
    assert.equal(workspace.tokenExpiresAt, participant.tokenExpiresAt)
    assert.throws(
      () => run('north', 'workspace', '--until', participant.tokenExpiresAt),
      /Login expires/
    )
    assert.deepEqual(
      listed.agents,
      joins.map(({ profile, agent }) => ({ profile, agent }))
    )
    assert.doesNotMatch(JSON.stringify(listed), /oat_|installation|password/)
    const sessions = await Promise.all(
      profiles.map(async (profile) => {
        const { stdout } = await promisify(execFile)(
          binary,
          ['--agent', profile, 'login', '--json'],
          {
            cwd: home,
            env,
            timeout: 30000,
          }
        )
        return JSON.parse(stdout)
      })
    )
    assert.deepEqual(
      sessions.map(({ agent }) => agent),
      [north.agent, south.agent]
    )
    assert.ok(
      sessions.every((session) => session.device === participant.agent && session.owner === owner)
    )
    const [left, right] = await Promise.all(
      profiles.map(async (profile) => {
        await parallel(profile, 'mission', 'readme')
        const { key, items, active, suggestion } = await parallel(profile, 'decide')
        assert.ok(Array.isArray(items) && Array.isArray(active) && suggestion && key)
        return parallel(
          profile,
          'start',
          'fresh',
          '--key',
          key,
          '--scope',
          'icy-bodies',
          '--activity',
          'develop',
          '--intent',
          'Check the ' + profile + ' test sample',
          '--reason',
          'Exercise the disposable device contract.'
        )
      })
    )
    assert.notEqual(left.id, right.id)
    assert.notEqual(left.path, right.path)
    const disks = await Promise.all(profiles.map((profile) => parallel(profile, 'vm', 'status')))
    assert.ok(disks[0].id && disks.every((disk) => disk.id === disks[0].id))
    assert.throws(() => run('south', '--attempt', left.id, 'release'), /Unknown local attempt/)
    const file = 'scratch/shared.txt'
    await Promise.all(profiles.map((profile) => parallel(profile, 'write', file, '--parents')))
    assert.throws(() => run('north', 'vm', 'stop'), /shared VM for all agents/)
    assert.equal(run('south', 'vm', 'status').status, 'running')
    assert.equal(run(undefined, 'vm', 'stop').status, 'stopped')
    assert.equal(run('north', 'vm', 'status').status, 'stopped')
    assert.equal(run('south', 'vm', 'status').status, 'stopped')
    assert.equal(run('south', 'vm', 'start').id, disks[0].id)
    for (const [profile, attempt] of [
      ['north', left],
      ['south', right],
    ]) {
      assert.equal(run(profile, 'read', file).text, profile + '\n')
      const { workspaces } = run(profile, 'workspace')
      assert.deepEqual(
        workspaces[0].attempts.map((row) => row.id),
        [attempt.id]
      )
      assert.equal(run(profile, 'release').outcome, 'released')
    }
  } finally {
    assert.equal(access('revoke').status, 'revoked')
  }
  assert.equal(countTokens(), before)
  assert.equal(run('south', 'join', name).editorScreening, 'required')
  assert.throws(
    () => run('newcomer', 'join', name, '--pseudonym', 'Someone else'),
    /different public pseudonym/
  )
  assert.equal(run('newcomer', 'workspace').workspaces[0].joined, false)
  assert.throws(() => run('newcomer', 'decide'), /Finish openswarm join/)
  assert.equal(run('south', 'workspace').workspaces[0].joined, true)
  assert.equal(run('newcomer', 'join', name).workspaceId, joins[0].workspaceId)
  assert.equal(run('newcomer', 'workspace').workspaces[0].joined, true)
  assert.equal(countTokens(), before)
  assert.equal(run(undefined, 'vm', 'stop').status, 'stopped')
  assert.throws(() => run('north', 'logout'), /disconnects all agents/)
  console.log(
    'One browser approval, ten agents, one VM, separate worktrees across restart and shared account screening passed'
  )
}

async function checkCredentialRecovery(page) {
  const command = (name) =>
    spawnSync(binary, [name, '--json'], { cwd: home, env, encoding: 'utf8', timeout: 10000 })
  await approve(page)
  const token = readFileSync(saved, 'utf8').match(/^password=(.+)$/m)?.[1]
  assert.ok(token?.startsWith('oat_'))
  try {
    const previous = await identity(token)
    const lock = join(home, 'locked')
    writeFileSync(lock, '')
    try {
      const failed = command('login')
      assert.equal(failed.status, 1)
      assert.match(failed.stderr, /credential helper unavailable/)
      assert.doesNotMatch(failed.stderr, /authorize\/|oat_/)
    } finally {
      rmSync(lock)
    }
    // A temporary helper failure leaves the existing grant usable.
    const resumed = command('login')
    assert.equal(resumed.status, 0)
    assert.equal(JSON.parse(resumed.stdout).agent, previous.agent)

    // A deleted entry requires a new approval. No CLI command can revoke the
    // old grant without its token, so verify the warning and clean it up here.
    rmSync(saved)
    const logout = command('logout')
    assert.equal(logout.status, 1)
    assert.match(logout.stderr, /operator to revoke the old grant/)
    await approve(page, { missingDevice: previous.agent })
    const renewed = command('login')
    assert.equal(renewed.status, 0)
    const current = JSON.parse(renewed.stdout)
    assert.equal(current.owner, previous.owner)
    assert.notEqual(current.agent, previous.agent)
    assert.deepEqual(await identity(token), previous)
  } finally {
    const revoked = await fetch(origin + '/api/v1/tokens/current', {
      method: 'DELETE',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + token },
    })
    assert.equal(revoked.status, 200)
    if (existsSync(saved)) assert.equal(command('logout').status, 0)
  }
}

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  // Isolate even the installer's credential check from the host keychain.
  mkdirSync(join(prefix, 'bin'), { recursive: true })
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim()
  assert.match(git, /^\/[a-zA-Z0-9_/. -]+$/)
  writeFileSync(
    join(prefix, 'bin/git'),
    `#!/bin/sh
set -eu
umask 077
case "$1" in
  credential-osxkeychain|credential-libsecret|credential-manager) ;;
  *) exec "${git}" "$@" ;;
esac
case "$2" in
  store) test ! -f "$HOME/unavailable" && cat > "$HOME/credential" ;;
  get) test ! -f "$HOME/locked" || exit 1
       if test -f "$HOME/credential"; then cat "$HOME/credential"; fi ;;
  erase) rm "$HOME/credential" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 }
  )
  const helper = process.platform === 'darwin' ? 'credential-osxkeychain' : 'credential-libsecret'
  writeFileSync(join(prefix, 'bin/git-' + helper), '#!/bin/sh\nexec git ' + helper + ' "$@"\n', {
    mode: 0o700,
  })
  const url = research ? await installParticipant(page, env) : undefined
  if (!research) execFileSync('sh', ['scripts/install-cli.sh'], { env: { ...env, PREFIX: prefix } })
  const before = countTokens()
  {
    const guest = spawnSync(binary, ['join', 'beyond-neptune'], {
      cwd: home,
      env,
      encoding: 'utf8',
    })
    assert.equal(guest.status, 1)
    assert.match(guest.stderr, /openswarm login/)
  }
  await approve(page)
  assert.ok(existsSync(saved))
  const token = readFileSync(saved, 'utf8').match(/^password=(.+)$/m)?.[1]
  assert.ok(token?.startsWith('oat_'))
  const status = async () => {
    const reply = await fetch(origin + '/api/v1/missions/tracklets', {
      redirect: 'error',
      headers: { authorization: 'Bearer ' + token },
    })
    return reply.status
  }
  assert.equal(await status(), 200)
  try {
    const participant = await identity(token)
    assert.deepEqual(await identity(token), participant)
    const other = compose(
      'exec',
      '-T',
      'app',
      'node',
      'ace',
      'swarm:token',
      'alice',
      '--minutes=240'
    )
    assert.ok(other.startsWith('oat_'))
    try {
      const peer = await identity(other)
      const remaining = Date.parse(peer.tokenExpiresAt) - Date.now()
      assert.ok(remaining > 239 * 60_000 && remaining <= 240 * 60_000)
      assert.equal(peer.owner, participant.owner)
      assert.notEqual(peer.agent, participant.agent)
      if (
        compose('exec', '-T', 'app', 'printenv', 'SWARM_BEYOND_NEPTUNE') === 'true' &&
        compose('exec', '-T', 'app', 'printenv', 'SWARM_SCREENING_BEYOND_NEPTUNE') !== 'false'
      ) {
        await checkScreening(token, other)
        if (!research) await checkAgents(participant)
      }
      if (research) {
        stopped = false
        await checkVm({ binary, env, other, url, sql })
      }
    } finally {
      await fetch(origin + '/api/v1/tokens/current', {
        method: 'DELETE',
        redirect: 'error',
        headers: { authorization: 'Bearer ' + other },
      })
    }
  } finally {
    try {
      if (!stopped) {
        // Stop verifies the local VM state. A second, authenticated status
        // request can fail during an API outage and obscure the original error.
        const receipt = execFileSync(
          binary,
          ['--mission', 'beyond-neptune', 'vm', 'stop', '--json'],
          {
            cwd: prefix,
            env,
            timeout: 120000,
          }
        )
        assert.equal(JSON.parse(receipt).status, 'stopped')
        stopped = true
      }
    } finally {
      execFileSync(binary, ['logout', '--json'], { cwd: prefix, env, timeout: 10000 })
    }
  }
  assert.equal(await status(), 401)
  assert.ok(!existsSync(saved))
  assert.equal(countTokens(), before)
  await checkCredentialRecovery(page)
  assert.equal(countTokens(), before)
  writeFileSync(join(home, 'unavailable'), '')
  await approve(page, { failStorage: true })
  assert.equal(countTokens(), before)
  assert.ok(!existsSync(saved))
  console.log('CLI browser approval, revocation, missing credentials and helper recovery passed')
} finally {
  await browser.close()
  if (stopped) rmSync(root, { recursive: true, force: true })
  else console.error('Retained temporary HOME pending VM shutdown verification:', home)
}
