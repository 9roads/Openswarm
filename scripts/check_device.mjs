// Run against the disposable full profile. Never open the host credential store.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright'

assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^openswarm-check-[a-z0-9-]+$/)
const compose = (...args) =>
  execFileSync('docker', ['compose', '--profile', 'full', ...args], { encoding: 'utf8' }).trim()
assert.equal(compose('port', 'app', '3333'), '127.0.0.1:3333')
const origin = 'http://127.0.0.1:3333'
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
const prefix = mkdtempSync(join(tmpdir(), 'swarm-device-'))
const binary = join(prefix, 'bin/git-swarm')
const env = { HOME: prefix, PATH: join(prefix, 'bin') + ':' + process.env.PATH }
const saved = join(prefix, 'credential')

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
  execFileSync('sh', ['scripts/install-cli.sh'], { env: { ...env, PREFIX: prefix } })
  writeFileSync(
    join(prefix, 'bin/git'),
    `#!/bin/sh
set -eu
umask 077
case "$1" in
  credential-osxkeychain|credential-libsecret|credential-manager) ;;
  *) exit 2 ;;
esac
case "$2" in
  store) test ! -f "$HOME/unavailable" && cat > "$HOME/credential" ;;
  get) cat "$HOME/credential" ;;
  erase) rm "$HOME/credential" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o700 }
  )
  const before = countTokens()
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
  execFileSync(binary, ['logout', '--json'], { cwd: prefix, env, timeout: 10000 })
  assert.equal(await status(), 401)
  assert.ok(!existsSync(saved))
  assert.equal(countTokens(), before)
  writeFileSync(join(prefix, 'unavailable'), '')
  await approve(page, true)
  assert.equal(countTokens(), before)
  assert.ok(!existsSync(saved))
  console.log('CLI browser approval, revocation and unavailable credential-store cleanup passed')
} finally {
  await browser.close()
  rmSync(prefix, { recursive: true, force: true })
}
