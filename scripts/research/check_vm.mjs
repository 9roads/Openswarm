// Reviewed, native-only fixtures for the opt-in check_device.mjs --vm contract.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setInterval } from 'node:timers/promises'
import { promisify } from 'node:util'
import { waitForAccountBudget } from './cli_fixture.mjs'

const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const skill = (home, folder) => join(home, folder, 'skills/openswarm/SKILL.md')
const allocatedKiB = (path) =>
  Number(execFileSync('du', ['-sk', path], { encoding: 'utf8' }).split(/\s/)[0])
const platform =
  process.platform + '-' + process.arch + (process.platform === 'linux' ? '-gnu' : '')
const executable = 'openswarm-' + platform + '.bin'
const install = (env, agent, url) =>
  execFileSync(join(env.HOME, executable), ['install', '--release', url, '--agent', agent], {
    env,
    cwd: env.HOME,
    timeout: 900000,
    stdio: 'pipe',
  })

export async function installParticipant(page, env) {
  const home = env.HOME
  await page.context().grantPermissions(['clipboard-write', 'clipboard-read'])
  await page.goto(env.SWARM_API + '/')
  await page.getByRole('button', { name: 'Join the swarm', exact: true }).click()
  await page.getByRole('button', { name: 'Copy prompt', exact: true }).click()
  await page.getByText('Copied', { exact: true }).waitFor()
  const prompt = await page.evaluate(() => navigator.clipboard.readText())
  const [url] = prompt.match(/https?:\/\/\S+/)
  const joinUrl = new URL(url)
  assert.equal(joinUrl.origin, env.SWARM_API)
  const [, release] = joinUrl.pathname.match(/^\/openswarm\/([a-f0-9]{64})\/join\.txt$/)
  const download = async (name, expected) => {
    const response = await fetch(new URL(name, joinUrl), {
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    })
    assert.ok(response.ok)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(sha256(bytes), expected)
    writeFileSync(join(home, name), bytes, { flag: 'wx', mode: name === executable ? 0o700 : 0o600 })
    return bytes
  }
  const instructions = (await download('join.txt', release)).toString()
  assert.ok(prompt.includes('mission slug beyond-neptune'))
  assert.ok(instructions.includes('mission slug supplied by the participant'))
  assert.ok(instructions.includes('openswarm decide --json'))
  for (const name of ['SKILL.md', 'manifest.json', 'LICENSES.txt']) {
    const lines = instructions.split('\n').filter((line) => line.endsWith('  ' + name))
    assert.equal(lines.length, 1)
    await download(name, lines[0].split(' ')[0])
  }
  const verified = readFileSync(join(home, 'SKILL.md'))
  const manifest = JSON.parse(readFileSync(join(home, 'manifest.json')))
  assert.equal(manifest.version, 2)
  const { file, sha256: expected } = manifest.platforms[platform]
  assert.equal(file, executable)
  assert.ok(instructions.includes(expected + '  ' + file))
  await download(file, expected)

  const conflict = join(home, '.agents/skills/openswarm')
  mkdirSync(conflict, { recursive: true })
  writeFileSync(join(conflict, 'SKILL.md'), 'unrelated')
  assert.throws(() => install(env, 'codex', url), /unrelated installation/)
  assert.equal(readFileSync(join(conflict, 'SKILL.md'), 'utf8'), 'unrelated')
  rmSync(conflict, { recursive: true })
  const began = performance.now()
  install(env, 'codex', url)
  console.log(
    'Installed and checked the CLI in %d ms. Release allocation %d KiB.',
    Math.round(performance.now() - began),
    allocatedKiB(join(home, '.local/share/openswarm'))
  )
  assert.deepEqual(readFileSync(skill(home, '.agents')), verified)
  assert.ok(!existsSync(join(home, '.zshrc')))
  const binary = join(home, '.local/bin/openswarm')
  const previous = realpathSync(binary)
  const path = join(home, 'manifest.json')
  const trusted = readFileSync(path)
  writeFileSync(path, '{}')
  assert.throws(() => install(env, 'claude', url), /Digest mismatch/)
  assert.equal(realpathSync(binary), previous)
  assert.ok(!existsSync(skill(home, '.claude')))
  writeFileSync(path, trusted)
  console.log('Verified the copied prompt, release, installer, failed upgrade and VM preflight.')
  return url
}

// Test only our own ephemeral loopback listener. The guest's default gateway
// is the local virtual router. Do not send probes to LAN or metadata services.
async function checkHostIsolation(binary, target, env) {
  let contacted = false
  const listener = createServer((socket) => {
    contacted = true
    socket.end('unexpected host access')
  })
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const port = String(listener.address().port)
    const test = `import ipaddress, socket, struct, sys
with open("/proc/net/route") as f:
    hops = [r.split()[2] for r in f if r.split()[1] == "00000000"]
gateway = socket.inet_ntoa(struct.pack("<I", int(hops[0], 16)))
assert ipaddress.ip_address(gateway).is_private
for address in ("127.0.0.1", "::ffff:127.0.0.1", gateway):
    try:
        with socket.create_connection((address, int(sys.argv[1])), timeout=3) as sock:
            sock.recv(32)
    except OSError:
        continue
    raise SystemExit("Unexpected loopback connection")
print("isolated")`
    const result = await promisify(execFile)(
      binary,
      [...target, 'exec', '--', 'python3', '-ISB', '-c', test, port],
      { cwd: env.HOME, env, timeout: 30000 }
    )
    assert.equal(result.stdout.trim(), 'isolated')
    assert.equal(contacted, false)
  } finally {
    listener.close()
  }
}

// Observe the installed release with the participant's actual five-minute
// policy. Running status in fresh processes must leave the idle timer alone.
async function checkIdleShutdown(vm, running) {
  const began = performance.now()
  const limit = running.limits.idleSeconds
  for await (const _ of setInterval(3000)) {
    const state = vm('status')
    const elapsed = (performance.now() - began) / 1000
    assert.equal(state.id, running.id)
    assert.equal(state.manualStop, false)
    assert.ok(elapsed <= limit + 10, 'VM survived its idle deadline and grace period')
    if (state.status === 'stopped') {
      assert.ok(elapsed >= limit - 3, 'VM stopped early')
      console.log('The installed CLI observed idle shutdown after %s s.', elapsed.toFixed(1))
      return
    }
    assert.ok(['running', 'draining'].includes(state.status), state.status)
  }
}

const header = '# /// script\n# dependencies = []\n# ///\n'
const entry = 'research/check.py'
const script = `# /// script
# requires-python = ">=3.13"
# dependencies = ["numpy==2.3.5", "astropy==8.0.3", "matplotlib==3.10.8"]
# ///
import astropy, json, numpy as np, os, statistics, sys
from pathlib import Path
from matplotlib import pyplot as plt
assert os.geteuid() == 1000
assert not set(os.environ).intersection({"SWARM_TOKEN", "OPENAI_API_KEY", "SSH_AUTH_SOCK", "UV_INDEX_URL"})
assert statistics.median([1, 2, 3]) == 2
assert json.loads(Path("swarm.json").read_text())["scope"] == "icy-bodies"
assert not os.access("/opt/openswarm/runner.py", os.W_OK)
x = np.arange(6)
plt.plot(x, 2 + x / 2, "o-")
plt.xlabel("Exposure")
plt.ylabel("Offset (pixels)")
plot = Path("scratch/candidate.png")
plt.savefig(plot)
assert plot.read_bytes().startswith(b"\\x89PNG")
print(json.dumps([sys.argv[1:], np.__version__, astropy.__version__]))
print("fixture on stderr", file=sys.stderr)
`

// Exercise the reviewed archive readers with the participant's network policy.
// Copy only their inputs into ignored guest scratch space. Never run downloaded code.
function checkArchives(write, run) {
  for (const file of [
    'missions/beyond-neptune/sources.json',
    'missions/beyond-neptune/catalogue.tsv',
    'scripts/neptune/baseline/detection.py',
    'scripts/neptune/practice-inputs.zip',
    ...['archive', 'decam', 'recovery', 'test_archive', 'test_decam', 'test_science'].map(
      (module) => 'scripts/beyond-neptune/' + module + '.py'
    ),
  ]) {
    const data = readFileSync(new URL('../../' + file, import.meta.url))
    assert.equal(write('scratch/' + file, data).sha256, sha256(data))
  }
  const file = 'research/archives.py'
  write(
    file,
    `# /// script
# dependencies = ["numpy==2.3.5", "astropy==8.0.3"]
# ///
import os, unittest
os.environ["BEYOND_LIVE"] = "1"
tests = unittest.defaultTestLoader.discover("scratch/scripts/beyond-neptune")
result = unittest.TextTestRunner(verbosity=2).run(tests)
if not result.testsRun or result.skipped or not result.wasSuccessful():
    raise SystemExit(1)
print(result.testsRun)
`
  )
  const live = run(file)
  assert.equal(live.status, 0, live.stderr)
  console.log('Passed %s archive checks including live public reads in the VM.', live.stdout.trim())
}

export async function checkVm({ binary, env, other, url, sql }) {
  const home = env.HOME
  const mission = 'beyond-neptune'
  const local = {
    ...env,
    OPENAI_API_KEY: 'test',
    SSH_AUTH_SOCK: '/not/a/socket',
    UV_INDEX_URL: 'https://unused.invalid',
  }
  const command = (args, options = {}) => {
    const result = spawnSync(binary, args, {
      cwd: home,
      env: local,
      encoding: 'utf8',
      timeout: 600000,
      ...options,
    })
    if (result.error) throw result.error
    return result
  }
  const json = (args, input) => {
    const result = command([...args, '--json'], { input })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const cli = (...args) => json(args)
  const began = performance.now()
  const first = cli('join', mission)
  console.log('First mission join took %d ms.', Math.round(performance.now() - began))
  assert.match(first.instructions, /^[a-f0-9]{40}$/)
  assert.equal(cli('join', mission).instructions, first.instructions)
  cli('default', mission)
  delete local.SWARM_API // Read only the installed origin and isolated keychain.
  assert.equal(cli('workspace').default, mission)
  const vm = (verb) => cli('vm', verb)
  const running = vm('status')
  assert.equal(running.status, 'running')
  const installed = realpathSync(binary)
  install(env, 'codex', url)
  assert.equal(realpathSync(binary), installed)
  assert.equal(vm('status').id, running.id)
  assert.equal(vm('status').status, 'running')
  assert.equal(running.manualStop, false)
  assert.deepEqual(running.limits, {
    cpus: 2,
    memoryMiB: 4096,
    diskGiB: 10,
    commandSeconds: 900,
    idleSeconds: 300,
    lifetimeSeconds: 7200,
  })
  assert.equal(running.verified, true)
  const storage = join(home, '.openswarm/vm')
  const provisionedKiB = allocatedKiB(storage)
  assert.equal(running.tools.python, '3.13.14')
  assert.equal(running.tools.uv, '0.12.2')
  assert.match(running.tools.git, /^git version /)
  assert.match(running.tools.lfs, /^git-lfs\//)
  assert.match(running.tools.rg, /^ripgrep /)
  assert.match(JSON.stringify(cli('mission', 'readme')), /Beyond Neptune/i)
  const board = cli('decide')
  assert.ok(Array.isArray(board.items) && Array.isArray(board.active) && board.suggestion)
  assert.equal(board.research.objectives.length, 3)
  const attempt = cli(
    'start',
    'fresh',
    '--key',
    board.key,
    '--scope',
    'icy-bodies',
    '--activity',
    'develop',
    '--intent',
    'Measure the apparent motion in a synthetic control.',
    '--reason',
    'Exercise the participant VM.'
  )
  const target = ['--attempt', attempt.id]
  const at = (...args) => cli(...target, ...args)
  const nextGroup = async () => {
    await waitForAccountBudget(sql)
    at('heartbeat')
  }
  const raw = (...args) => command([...target, ...args])
  const write = (path, data, expect) =>
    json([...target, 'write', path, '--parents', ...(expect ? ['--expect', expect] : [])], data)
  const exec = (...args) => {
    const result = raw('exec', '--', ...args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout.trim()
  }
  const run = (...args) => raw('run', ...args)
  assert.equal(exec('pwd'), '/work/attempts/' + attempt.id)
  assert.equal(exec('id', '-u'), '1000')
  assert.equal(
    exec(
      'python3',
      '-ISB',
      '-c',
      'import glob; print(glob.glob("/dev/nvidia*") + glob.glob("/dev/dri/render*") + glob.glob("/dev/kfd"))'
    ),
    '[]'
  )
  await checkHostIsolation(binary, target, local)
  assert.doesNotMatch(exec('env'), /SWARM_TOKEN|OPENAI_API_KEY|SSH_AUTH_SOCK|UV_INDEX_URL|oat_/)
  assert.equal(raw('exec', '--', 'test', '-e', join(home, 'credential')).status, 1)
  assert.equal(raw('exec', '--', 'test', '-e', 'AGENTS.md').status, 1)
  assert.doesNotMatch(exec('git', 'config', '--local', '--list'), /oat_|authorization:|ticket=/i)
  const note = 'scratch/note.txt'
  const original = write(note, 'trial\n')
  assert.equal(original.sha256, sha256('trial\n'))
  const edit = [...target, 'edit', note, '--expect', original.sha256]
  const input = JSON.stringify({ old: 'trial', new: 'control' })
  const changed = json(edit, input)
  assert.equal(command(edit, { input }).status, 1)
  assert.equal(at('read', note).sha256, changed.sha256)
  const patch = '--- a/' + note + '\n+++ b/' + note + '\n@@ -1 +1 @@\n-control\n+control 2\n'
  const apply = [...target, 'patch']
  assert.equal(command(apply, { input: patch + patch.replaceAll(note, '../bad.txt') }).status, 1)
  assert.equal(at('read', note).sha256, changed.sha256)
  json(apply, patch)
  assert.equal(at('read', note, '--lines', '1-1').text, 'control 2\n')
  assert.ok(at('ls', 'scratch').entries.some((e) => e.path === note))
  exec('ln', '-s', '../scratch/note.txt', 'scratch/alias.txt')
  for (const name of [
    'scratch/../bad',
    '/tmp/bad',
    'scratch/alias.txt',
    'research/AGENTS.md',
    '.git/config',
  ]) {
    assert.equal(command([...target, 'write', name, '--parents'], { input: 'blocked' }).status, 1)
  }
  assert.equal(at('read', note).text, 'control 2\n')
  await nextGroup()
  write('research/statistics.py', 'raise AssertionError("Unexpected peer module import")\n')
  const draft = write(entry, script)
  const args = ['--json', '--help', 'a b', 'a\'b"c', '$(literal)', '--seed', '19']
  for (const cache of ['cold', 'warm']) {
    if (cache === 'warm') {
      vm('stop')
      assert.equal(vm('status').manualStop, true)
      assert.equal(at('status').outcome, 'active')
      assert.equal(raw('read', entry).status, 1)
      assert.equal(vm('status').status, 'stopped')
      vm('start')
      assert.equal(vm('status').id, running.id)
      assert.equal(at('read', entry).sha256, draft.sha256)
    }
    const before = Date.now()
    const result = run(entry, ...args)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), [args, '2.3.5', '8.0.3'])
    assert.match(result.stderr, /fixture on stderr/)
    const report = JSON.parse(at('read', 'scratch/openswarm-run.json').text)
    assert.equal(report.schema, 'openswarm.run.v1')
    assert.deepEqual(report.script, { path: entry, sha256: draft.sha256 })
    assert.equal(report.inputs['swarm.json'], at('read', 'swarm.json').sha256)
    assert.equal(report.resources.cpus, running.limits.cpus)
    assert.equal(report.packages.numpy, '2.3.5')
    assert.equal(report.packages.astropy, '8.0.3')
    assert.match(report.python, /^3\.13\./)
    assert.match(report.uv, /^\d+\.\d+\.\d+$/)
    assert.equal(report.seed, 19)
    assert.equal(report.exit, 0)
    assert.ok(report.arch && report.image)
    assert.ok(!report.args.includes('$(literal)'))
    assert.doesNotMatch(exec('git', 'status', '--short'), /scratch/)
    console.log('Astronomy and plot passed with a %s cache in %d ms.', cache, Date.now() - before)
  }
  const alternate = 'research/alternative.py'
  write(alternate, script.replace('numpy==2.3.5', 'numpy==2.3.4'))
  const second = run(alternate)
  assert.equal(second.status, 0, second.stderr)
  assert.equal(JSON.parse(second.stdout)[1], '2.3.4')
  assert.equal(JSON.parse(run(entry).stdout)[1], '2.3.5')
  console.log(
    'Runtime allocation was %d KiB after join and %d KiB with both NumPy versions.',
    provisionedKiB,
    allocatedKiB(storage)
  )
  exec('ln', '-s', 'check.py', 'research/alias.py')
  for (const name of [
    '../check.py',
    'research/../check.py',
    'research/alias.py',
    '/work/check.py',
    'python',
  ]) {
    assert.equal(run(name).status, 1)
  }
  await nextGroup()
  exec('touch', entry + '.lock')
  assert.equal(run(entry).status, 1)
  exec('rm', entry + '.lock')
  let previous = draft.sha256
  const replace = (data) => {
    previous = write(entry, data, previous).sha256
  }
  for (const metadata of [
    '# requires-python = ">=4"\n# dependencies = []',
    '# dependencies = ["numpy"]',
    '# dependencies = ["a @ https://unused.invalid/"]',
    '# dependencies = []\n# [tool.uv]',
  ]) {
    replace('# /// script\n' + metadata + '\n# ///\nraise SystemExit(17)\n')
    assert.equal(run(entry).status, 1)
  }
  replace('# /// script\n# dependencies = ["numpy==0.0.0"]\n# ///\nraise SystemExit(17)\n')
  const missing = run(entry)
  assert.notEqual(missing.status, 0)
  assert.notEqual(missing.status, 17)
  assert.match(missing.stderr, /numpy==0\.0\.0/)
  replace(header + 'raise SystemExit(17)\n')
  assert.equal(run(entry).status, 17)
  // Each device must read the instructions itself. Reach the lease check
  // on the second device without ever transferring the first one's draft.
  const replacement = { ...local, SWARM_API: env.SWARM_API, SWARM_TOKEN: other }
  const instructions = command(['--mission', mission, 'mission', 'readme', '--json'], {
    env: replacement,
  })
  assert.equal(instructions.status, 0, instructions.stderr)
  assert.equal(JSON.parse(instructions.stdout).instructions, first.instructions)
  for (const args of [
    [...target, 'run', entry],
    ['resume', attempt.id],
  ]) {
    const otherResult = command(['--mission', mission, ...args], { env: replacement })
    assert.equal(otherResult.status, 1)
    assert.match(otherResult.stderr, /wrong_agent|another device|lease changed/)
  }
  replace(header + 'import time\nprint("ready", flush=True)\ntime.sleep(60)\n')
  // The program never drains stdin. Even a full pipe must respect the timeout.
  const pending = join(home, 'unread-input')
  writeFileSync(pending, Buffer.alloc(2 << 20))
  const unread = openSync(pending, 'r')
  try {
    const result = command([...target, '--timeout', '2', 'run', entry], {
      stdio: [unread, 'pipe', 'pipe'],
      timeout: 20000,
    })
    assert.equal(result.status, 124, result.stderr)
  } finally {
    closeSync(unread)
    rmSync(pending)
  }
  for (const signal of ['SIGINT', 'SIGKILL']) {
    const child = spawn(binary, [...target, 'run', entry], {
      cwd: home,
      env: local,
      timeout: 90000,
    })
    const done = once(child, 'close')
    try {
      const [line] = await once(createInterface({ input: child.stdout }), 'line', {
        signal: AbortSignal.timeout(30000),
      })
      assert.equal(line, 'ready')
      if (signal === 'SIGINT') {
        at('heartbeat')
        assert.match(raw('clean', '--uv-cache').stderr, /in progress|busy|already running/)
      }
      child.kill(signal)
      const result = await done
      if (signal === 'SIGINT') assert.equal(result[0], 130)
      else assert.equal(result[1], signal)
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
  }
  const { operation } = at('status')
  assert.equal(operation.target, attempt.id)
  assert.equal(operation.command, 'run')
  assert.match(raw('run', entry).stderr, /outcome_unknown/)
  assert.equal(at('read', entry).sha256, previous)
  const inspect = () => command([...target, 'read', entry, '--json'], { env: replacement })
  const inspected = inspect()
  assert.equal(inspected.status, 0, inspected.stderr)
  assert.equal(JSON.parse(inspected.stdout).sha256, previous)
  const stop = command(['vm', 'stop', '--json'], {
    env: { ...local, SWARM_API: env.SWARM_API, SWARM_TOKEN: 'revoked' },
  })
  assert.equal(stop.status, 0, stop.stderr)
  assert.equal(JSON.parse(stop.stdout).status, 'stopped')
  assert.equal(at('recover', operation.id).replayed, false)
  assert.equal(at('status').operation, undefined)
  assert.match(inspect().stderr, /another device/)
  assert.equal(vm('status').status, 'stopped')
  await nextGroup()
  vm('start')
  assert.equal(at('read', entry).sha256, previous)
  console.log(
    'Checked recipe validation, argument handling, isolation, exit status, timeout and cancellation.'
  )
  await checkIdleShutdown(vm, running)
  at('heartbeat')
  cli('active')
  assert.equal(vm('status').status, 'stopped')
  assert.equal(at('read', entry).sha256, previous)
  const awake = vm('status')
  assert.equal(awake.id, running.id)
  assert.equal(awake.status, 'running')
  assert.ok(awake.verified)
  console.log('A guest read woke the same VM with the unpublished script intact.')
  if (process.env.BEYOND_LIVE === '1') checkArchives(write, run)
  const handoff = 'Synthetic motion is linear. Check a second control.'
  at('handoff', handoff)
  const registered = () =>
    cli('workspace')
      .workspaces.filter((w) => w.slug === mission)
      .flatMap((w) => w.attempts)
      .filter((a) => a.id === attempt.id)
  assert.equal(registered()[0].handoff, handoff)
  const before = realpathSync(binary)
  assert.equal(command(['vm', 'config', '--cpus', '1']).status, 1)
  assert.match(command(['vm', 'remove', running.id]).stderr, /outstanding|active|dirty/)
  vm('stop')
  assert.equal(command(['vm', 'config', '--disk', '9GiB']).status, 1)
  const resize = cli('vm', 'config', '--cpus', '1', '--memory', '2GiB')
  assert.equal(resize.changed, true)
  assert.equal(resize.limits.cpus, 1)
  assert.equal(resize.limits.memoryMiB, 2048)
  assert.equal(command(['vm', 'config', '--cpus', '2']).status, 1)
  install(env, 'claude', url)
  assert.equal(realpathSync(binary), before)
  assert.deepEqual(readFileSync(skill(home, '.claude')), readFileSync(skill(home, '.agents')))
  vm('start')
  const resized = vm('status')
  assert.equal(resized.id, running.id)
  assert.equal(resized.verified, true)
  assert.deepEqual(resized.limits, resize.limits)
  assert.equal(exec('python3', '-ISB', '-c', 'import os; print(len(os.sched_getaffinity(0)))'), '1')
  assert.equal(at('clean', '--uv-cache').removed, 'uv-cache')
  assert.equal(at('read', entry).sha256, previous)
  const resume = () =>
    promisify(execFile)(binary, ['resume', attempt.id, '--json'], {
      cwd: home,
      env: local,
      timeout: 60000,
    })
  const results = await Promise.allSettled([resume(), resume()])
  const successes = results.filter((r) => r.status === 'fulfilled')
  assert.ok(successes.length)
  for (const result of results) {
    if (result.status === 'fulfilled')
      assert.equal(JSON.parse(result.value.stdout).path, attempt.path)
    else assert.match(result.reason.stderr, /in progress|busy|locked/)
  }
  assert.deepEqual(
    registered().map((a) => a.path),
    [attempt.path]
  )
  assert.equal(at('read', entry).sha256, previous)
  at('release')
  assert.match(command(['resume', attempt.id]).stderr, /lease_lost|lease changed/)
  assert.equal(run(entry).status, 1)
  assert.equal(at('read', entry).sha256, previous)
  console.log(
    'Preserved dirty work through resume, verified reinstall, cleanup, competing resumes and release.'
  )
}
