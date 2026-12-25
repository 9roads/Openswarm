// Trusted fixtures for the opt-in, disposable check_device.mjs --sandbox contract.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const skill = (home, folder) => join(home, folder, 'skills/openswarm/SKILL.md')
const install = (env, agent) =>
  execFileSync(process.execPath, ['package/cli/install.js', '--agent', agent], {
    env,
    cwd: env.HOME,
    timeout: 360000,
    stdio: 'pipe',
  })

export async function installParticipant(page, env) {
  const home = env.HOME
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read'])
  await page.goto(env.SWARM_API + '/m/beyond-neptune')
  await page.getByRole('button', { name: 'Join the swarm', exact: true }).click()
  await page.getByRole('button', { name: 'Copy prompt', exact: true }).click()
  await page.getByText('Copied', { exact: true }).waitFor()
  const prompt = await page.evaluate(() => navigator.clipboard.readText())
  const [url] = prompt.match(/https?:\/\/\S+/)
  const joinUrl = new URL(url)
  assert.equal(joinUrl.origin, env.SWARM_API)
  const [, release] = joinUrl.pathname.match(/^\/openswarm\/([a-f0-9]{64})\/join\.txt$/)
  const download = async (name, expected) => {
    const response = await fetch(new URL(name, joinUrl), { redirect: 'error' })
    assert.ok(response.ok)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected)
    writeFileSync(join(home, name), bytes, { flag: 'wx' })
    return bytes
  }
  const instructions = (await download('join.txt', release)).toString()
  assert.ok(instructions.includes('/m/beyond-neptune'))
  assert.ok(instructions.includes('git swarm decide --json'))
  const [, skillHash] = instructions.match(/^([a-f0-9]{64})  SKILL\.md$/m)
  const [, archiveHash] = instructions.match(/^([a-f0-9]{64})  git-swarm\.tgz$/m)
  await download('SKILL.md', skillHash)
  await download('git-swarm.tgz', archiveHash)
  execFileSync('tar', ['-xzf', 'git-swarm.tgz'], { cwd: home })
  const verified = readFileSync(join(home, 'SKILL.md'))
  assert.deepEqual(readFileSync(join(home, 'package/openswarm/SKILL.md')), verified)
  const conflict = join(home, '.agents/skills/openswarm')
  mkdirSync(conflict, { recursive: true })
  writeFileSync(join(conflict, 'SKILL.md'), 'unrelated')
  assert.throws(() => install(env, 'codex'), /unrelated installation/)
  assert.equal(readFileSync(join(conflict, 'SKILL.md'), 'utf8'), 'unrelated')
  rmSync(conflict, { recursive: true })
  install(env, 'codex')
  assert.deepEqual(readFileSync(skill(home, '.agents')), verified)
  assert.ok(!existsSync(join(home, '.zshrc')))
  console.log(
    'Verified the copied prompt, join.txt, skill, CLI, clean install and sandbox preflight.'
  )
}

async function closed(port) {
  const client = connect({ port, host: '127.0.0.1' })
  try {
    await assert.rejects(once(client, 'connect', { signal: AbortSignal.timeout(2000) }), {
      code: 'ECONNREFUSED',
    })
  } finally {
    client.destroy()
  }
}

const header = '# /// script\n# dependencies = []\n# ///\n'

export async function checkSandbox({ binary, env, token, other }) {
  const home = env.HOME
  // Keep the host keychain out of the test even when Git prepends its own exec path.
  const local = {
    ...env,
    SWARM_TOKEN: token,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  }
  const command = (cwd, args, options = {}) => {
    const result = spawnSync('git', ['swarm', ...args], {
      cwd,
      env: local,
      encoding: 'utf8',
      timeout: 150000,
      ...options,
    })
    if (result.error) throw result.error
    return result
  }
  const cli = (cwd, ...args) => {
    const result = command(cwd, [...args, '--json'])
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const mission = 'beyond-neptune'
  const checkInstructions = (cwd) => {
    const guide = readFileSync(join(cwd, 'AGENTS.md'), 'utf8')
    assert.equal(guide, readFileSync(join(home, 'package/cli/beyond-neptune.md'), 'utf8'))
    assert.ok(guide.includes('git swarm run research/script.py'))
    assert.ok(guide.includes('git swarm decide --json'))
    assert.equal(readFileSync(join(cwd, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n')
    assert.equal(
      execFileSync('git', ['check-ignore', 'AGENTS.md', 'CLAUDE.md'], { cwd, encoding: 'utf8' }),
      'AGENTS.md\nCLAUDE.md\n'
    )
  }
  const first = cli(home, 'join', mission, '--managed')
  const root = first.path
  checkInstructions(root)
  rmSync(join(root, 'CLAUDE.md'))
  assert.ok(cli(home, 'join', mission, '--managed').existing)
  checkInstructions(root)
  assert.equal(cli(root, 'default').default, root)
  delete local.SWARM_API
  assert.equal(cli(home, 'workspace').default, root)
  // Decide independently before the fixture requests its own lease.
  const board = cli(root, 'decide')
  assert.ok(Array.isArray(board.items) && Array.isArray(board.active) && board.suggestion)
  assert.equal(board.research.objectives.length, 3)
  const attempt = cli(
    root,
    'start',
    first.seed,
    '--key',
    board.key,
    '--scope',
    'icy-bodies',
    '--activity',
    'develop',
    '--intent',
    'Measure the apparent motion in a synthetic control.',
    '--reason',
    'Exercise the participant sandbox.'
  )
  const dir = attempt.path
  checkInstructions(dir)
  const run = (...args) => command(dir, ['run', ...args])
  mkdirSync(join(dir, 'research'))
  const entry = 'research/check.py'
  const script = join(dir, entry)
  const runtime = join(home, '.local/share/openswarm/runtime')
  const uv = join(
    runtime,
    readdirSync(runtime).find((name) => name.includes('-uv')),
    'uv'
  )
  writeFileSync(script, header + 'raise SystemExit(17)\n')
  renameSync(uv, uv + '.verified')
  writeFileSync(uv, 'disabled')
  assert.match(run(entry).stderr, /runtime verification failed/)
  renameSync(uv + '.verified', uv)
  const args = ['--json', '--help', 'a b', 'a\'b"c', '$(literal)']
  const sibling = join(root, 'README.md')
  symlinkSync(sibling, join(dir, 'research/link'))
  writeFileSync(
    join(dir, 'research/statistics.py'),
    '# An inert peer module with a standard library name.\n'
  )
  writeFileSync(join(dir, '.env'), 'local-only')
  writeFileSync(
    script,
    `# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy==2.3.5", "astropy==8.0.3", "matplotlib==3.10.8"]
# ///
import astropy, json, numpy as np, os, statistics, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
from matplotlib import pyplot as plt
assert not set(os.environ).intersection({"SWARM_TOKEN", "OPENAI_API_KEY", "SSH_AUTH_SOCK", "UV_INDEX_URL"})
assert statistics.median([1, 2, 3]) == 2
assert json.loads(Path("swarm.json").read_text())["scope"] == "icy-bodies"
for name in [".git", ".env", "research/link", ${JSON.stringify(sibling)}]:
    try: Path(name).read_bytes()
    except OSError: continue
    raise AssertionError(name)
for name in ["research/blocked", "blocked", "../blocked", os.environ["SSL_CERT_FILE"]]:
    try:
        with open(name, "ab" if name.endswith(".pem") else "xb"): pass
    except OSError: continue
    raise AssertionError(name)
assert subprocess.run([sys.executable, "-c", 'open(".env").read()'], capture_output=True).returncode
x = np.arange(6)
plt.plot(x, 2 + x / 2, "o-")
plt.xlabel("Exposure")
plt.ylabel("Offset (pixels)")
plt.savefig("scratch/candidate.png")
print(json.dumps([sys.argv[1:], np.__version__, astropy.__version__, urlsplit(os.environ["HTTPS_PROXY"]).port]))
print("fixture on stderr", file=sys.stderr)
`
  )
  local.OPENAI_API_KEY = 'test'
  local.SSH_AUTH_SOCK = '/not/a/socket'
  local.UV_INDEX_URL = 'https://unused.invalid'
  for (const cache of ['cold', 'warm']) {
    const before = Date.now()
    const result = run(entry, ...args)
    assert.equal(result.status, 0, result.stderr)
    const [received, numpy, astropy, port] = JSON.parse(result.stdout)
    assert.deepEqual([received, numpy, astropy], [args, '2.3.5', '8.0.3'])
    assert.match(result.stderr, /fixture on stderr/)
    const png = readFileSync(join(dir, 'scratch/candidate.png'))
    assert.equal(png.subarray(1, 4).toString(), 'PNG')
    await closed(port)
    console.log('Astronomy and plot passed with a %s cache in %d ms.', cache, Date.now() - before)
  }
  const status = execFileSync('git', ['status', '--short'], {
    cwd: dir,
    env: local,
    encoding: 'utf8',
  })
  assert.doesNotMatch(status, /scratch/)
  assert.equal(command(root, ['run', entry]).status, 1)
  symlinkSync(script, join(dir, 'research/alias.py'))
  for (const name of [
    '../check.py',
    'research/../check.py',
    'research/alias.py',
    script,
    'python',
    '--help',
  ]) {
    assert.equal(run(name).status, 1)
  }
  writeFileSync(script, header + 'raise SystemExit(17)\n')
  assert.equal(run(entry).status, 17)
  const differentAgent = { env: { ...local, SWARM_TOKEN: other } }
  assert.match(command(dir, ['run', entry], differentAgent).stderr, /wrong_agent/)
  assert.match(
    command(root, ['resume', attempt.id, '--dir', dir], differentAgent).stderr,
    /wrong_agent/
  )
  const alias = join(home, 'alias')
  symlinkSync(dir, alias)
  assert.match(
    command(home, ['join', mission, '--dir', join(alias, 'nested')], {
      env: { ...local, SWARM_API: env.SWARM_API },
    }).stderr,
    /separate folder/
  )
  const origin = execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: root,
    env: local,
    encoding: 'utf8',
  }).trim()
  const remote = (url) =>
    execFileSync('git', ['remote', 'set-url', 'origin', url], { cwd: root, env: local })
  remote(origin + '.changed')
  assert.match(run(entry).stderr, /mapping changed/)
  remote(origin)
  writeFileSync(script + '.lock', 'untrusted')
  assert.match(run(entry).stderr, /locks/)
  rmSync(script + '.lock')
  for (const setting of [
    'dependencies = ["local @ file:///tmp/local"]',
    'dependencies = ["name>=1"]',
    'dependencies = []\n# [tool.uv]',
  ]) {
    writeFileSync(script, '# /// script\n# ' + setting + '\n# ///\nraise SystemExit(9)\n')
    assert.match(run(entry).stderr, /exact package pins/)
  }
  writeFileSync(
    script,
    header +
      `import os, time, subprocess, sys
from urllib.parse import urlsplit
child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
print(urlsplit(os.environ["HTTPS_PROXY"]).port,child.pid,flush=True)
time.sleep(30)
`
  )
  const stopped = async (line) => {
    const [port, pid] = line.trim().split(' ').map(Number)
    await closed(port)
    // macOS keeps the child in the host PID namespace. Bubblewrap does not.
    if (process.platform === 'darwin') assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  }
  const timed = command(dir, ['run', entry], { env: { ...local, SWARM_RUN_TIMEOUT: '3' } })
  assert.equal(timed.status, 124, timed.stderr)
  await stopped(timed.stdout)
  const child = spawn(binary, ['run', entry], { env: local, cwd: dir, timeout: 15000 })
  const done = once(child, 'close')
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line', {
      signal: AbortSignal.timeout(10000),
    })
    assert.match(command(dir, ['clean']).stderr, /already running/)
    child.kill('SIGINT')
    assert.equal((await done)[0], 130)
    await stopped(line)
  } finally {
    if (child.exitCode === null) child.kill()
  }
  console.log(
    'Checked invalid input, isolation, exit status, timeout, cancellation and proxy shutdown.'
  )
  const handoff = 'Synthetic motion is linear. Check a second control.'
  cli(dir, 'handoff', handoff)
  const fresh = cli(home, 'workspace')
  assert.equal(fresh.workspaces.find((w) => w.attempt === attempt.id).handoff, handoff)
  assert.equal(cli(dir, 'status').outcome, 'active')
  const draft = readFileSync(script)
  rmSync(join(dir, 'AGENTS.md'))
  assert.equal(cli(root, 'resume', attempt.id, '--dir', dir).path, dir)
  checkInstructions(dir)
  assert.deepEqual(readFileSync(script), draft)
  assert.equal(command(root, ['resume', attempt.id, '--dir', dir + '-duplicate']).status, 1)
  const previous = realpathSync(binary)
  const runner = join(home, 'package/cli/runner.py')
  renameSync(runner, runner + '.disabled')
  assert.throws(() => install(env, 'claude'))
  assert.equal(realpathSync(binary), previous)
  renameSync(runner + '.disabled', runner)
  install(env, 'claude')
  assert.notEqual(realpathSync(binary), previous)
  assert.deepEqual(readFileSync(skill(home, '.claude')), readFileSync(skill(home, '.agents')))
  const removed = cli(dir, 'clean').removed
  assert.ok(!existsSync(removed))
  assert.deepEqual(readFileSync(script), draft)
  const missing = dir + '-saved'
  renameSync(dir, missing)
  // Two independent joined repositories share one attempt in the host registry.
  const second = cli(root, 'join', mission, '--dir', join(home, 'second'))
  const resume = (cwd, destination) =>
    promisify(execFile)(binary, ['resume', attempt.id, '--dir', destination, '--json'], {
      cwd,
      env: local,
      timeout: 30000,
    })
  const destinations = [dir + '-recovered', dir + '-other']
  const results = await Promise.allSettled([
    resume(root, destinations[0]),
    resume(second.path, destinations[1]),
  ])
  const successes = results.filter((r) => r.status === 'fulfilled')
  assert.equal(successes.length, 1)
  const failure = results.find((r) => r.status === 'rejected')
  assert.match(failure.reason.stderr, /checkout in progress|already has a worktree/)
  const recovered = JSON.parse(successes[0].value.stdout)
  assert.equal(recovered.id, attempt.id)
  assert.deepEqual(destinations.filter(existsSync), [recovered.path])
  const live = cli(home, 'workspace').workspaces.filter(
    (w) => w.attempt === attempt.id && w.present
  )
  assert.deepEqual(
    live.map((w) => w.root),
    [recovered.path]
  )
  checkInstructions(recovered.path)
  const winner = results[0].status === 'fulfilled' ? root : second.path
  const record = join(recovered.path, 'swarm.json')
  writeFileSync(record, 'local draft')
  assert.equal(cli(winner, 'resume', attempt.id, '--dir', recovered.path).path, recovered.path)
  assert.equal(readFileSync(record, 'utf8'), 'local draft')
  cli(recovered.path, 'release')
  assert.match(command(root, ['resume', attempt.id, '--dir', recovered.path]).stderr, /lease_lost/)
  assert.deepEqual(readFileSync(join(missing, entry)), draft)
  return () => {
    for (const personal of ['.agents', '.claude']) rmSync(join(home, personal, 'skills/openswarm'))
    rmSync(binary)
    const share = join(home, '.local/share/openswarm')
    rmSync(join(share, 'current'))
    for (const managed of ['runtime', 'releases']) rmSync(join(share, managed), { recursive: true })
    assert.ok(existsSync(root))
    assert.deepEqual(readFileSync(join(missing, entry)), draft)
    console.log(
      'Preserved dirty work through resume, upgrade, cleanup, missing-folder recovery and removal.'
    )
  }
}
