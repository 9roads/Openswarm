// Run against the disposable full profile. Never open the host credential store.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright'
import { installParticipant, checkSandbox } from './research/check_sandbox.mjs'

assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^openswarm-check-[a-z0-9-]+$/)
const compose = (...args) =>
  execFileSync('docker', ['compose', '--profile', 'full', ...args], { encoding: 'utf8' }).trim()
const address = compose('port', 'app', '3333')
assert.match(address, /^127\.0\.0\.1:[0-9]+$/)
const origin = 'http://' + address
const countTokens = () =>
  compose(
    'exec',
    '-T',
    'postgres',
    'psql',
    '-U',
    'openswarm',
    '-Atc',
    'SELECT count(*) FROM auth_access_tokens'
  )
const research = process.argv.includes('--sandbox')
const home = mkdtempSync(join(realpathSync(tmpdir()), 'swarm device-'))
const prefix = join(home, '.local')
const binary = join(prefix, 'bin/git-swarm')
const env = { HOME: home, SWARM_API: origin, PATH: join(prefix, 'bin') + ':' + process.env.PATH }
const saved = join(home, 'credential')

async function approve(page, failStorage = false) {
  const child = spawn(binary, ['login', '--json'], { cwd: prefix, env, timeout: 45000 })
  const done = once(child, 'close')
  try {
    const lines = createInterface({ input: child.stderr })
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(10000) })
    const { url, code } = JSON.parse(line)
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

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  if (research) await installParticipant(page, env)
  else execFileSync('sh', ['scripts/install-cli.sh'], { env })
  // Only the credential calls use this wrapper. All other CLI Git calls
  // delegate to the stock Git with its usual executable path.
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
  get) if test -f "$HOME/credential"; then cat "$HOME/credential"; fi ;;
  erase) rm "$HOME/credential" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 }
  )
  const before = countTokens()
  if (research) {
    const guest = spawnSync(binary, ['join', 'beyond-neptune', '--managed'], {
      cwd: home,
      env,
      encoding: 'utf8',
    })
    assert.equal(guest.status, 1)
    assert.match(guest.stderr, /git swarm login/)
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
  let removeParticipant
  try {
    if (research) {
      const other = compose('exec', '-T', 'app', 'node', 'ace', 'swarm:token', 'alice')
      assert.ok(other.startsWith('oat_'))
      try {
        removeParticipant = await checkSandbox({ binary, env, token, other })
      } finally {
        await fetch(origin + '/api/v1/tokens/current', {
          method: 'DELETE',
          redirect: 'error',
          headers: { authorization: 'Bearer ' + other },
        })
      }
    }
  } finally {
    execFileSync(binary, ['logout', '--json'], { cwd: prefix, env, timeout: 10000 })
  }
  assert.equal(await status(), 401)
  assert.ok(!existsSync(saved))
  assert.equal(countTokens(), before)
  writeFileSync(join(home, 'unavailable'), '')
  await approve(page, true)
  assert.equal(countTokens(), before)
  assert.ok(!existsSync(saved))
  console.log('CLI browser approval, revocation and unavailable credential-store cleanup passed')
  removeParticipant?.()
} finally {
  await browser.close()
  rmSync(home, { recursive: true, force: true })
}
