// Run only through check_vm_lifecycle.mjs. Never use a participant's real HOME.
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { setInterval } from 'node:timers/promises'
import { sdkVersion } from '../../cli/native.ts'
import ResearchRuntime from '../../cli/runtime.ts'
import MissionVm, { defaults, VmPolicy } from '../../cli/sandbox.ts'
import Workspace, { State } from '../../cli/workspace.ts'

assert.ok(process.send && process.argv[2] === '--vm')
const home = homedir()
assert.equal(dirname(home), realpathSync('/tmp'))
assert.match(home, /\/os-life-[a-zA-Z0-9]{6}$/)
assert.equal(realpathSync(home), home)
assert.equal(lstatSync(home).mode & 0o077, 0)
const runtime = new ResearchRuntime()
const local = await runtime.ready()
const limits = { ...defaults, idleSeconds: 12, lifetimeSeconds: 35 }
const grace = 10
const guest = `import os, time
with open("/tmp/openswarm-lifecycle", "x") as f:
    f.write("saved")
    f.flush()
    os.fsync(f.fileno())
print("started", flush=True)
time.sleep(90)
`

// Restrict process queries to the Node process that booted this test VM.
// Never signal a hypervisor PID. Observe its exit independently of SDK state.
function machinePid(parent) {
  const pid = execFileSync('/usr/bin/pgrep', ['-P', String(parent), '-x', 'msb'], {
    encoding: 'utf8',
    timeout: 5000,
  }).trim()
  assert.match(pid, /^[1-9][0-9]*$/)
  return Number(pid)
}

function checkIsolated(pid) {
  const command =
    process.platform === 'linux'
      ? readFileSync('/proc/' + pid + '/environ', 'utf8')
      : execFileSync('/bin/ps', ['-E', '-p', String(pid), '-o', 'command='], {
          encoding: 'utf8',
          timeout: 5000,
        })
  assert.ok(command.includes('MSB_HOME=' + runtime.home), 'Cannot inspect the isolated runtime')
  assert.ok(!command.includes('openswarm-test-secret'), 'The local runtime inherited a host secret')
}

async function busyClient(name) {
  const setup = name.startsWith('check-')
  assert.match(name, setup ? /^check-[a-f0-9]{8}$/ : /^os-[a-f0-9]{24}$/)
  runtime.checkHost()
  const policy = new VmPolicy(name, runtime.image, limits, setup ? 'setup' : 'mission')
  const before = performance.now()
  const vm = await policy.builder(local).create()
  if (!setup) console.log('Cold image and boot took %d ms.', Math.round(performance.now() - before))
  assert.equal(vm.ownsLifecycle, setup)
  await policy.verify(vm, local)
  await policy.capacity(vm)
  const job = await vm.execStreamWith('/usr/local/bin/python3', (b) =>
    b.args(['-ISB', '-c', guest]).cwd('/').user('1000:1000').timeoutMilliseconds(95000)
  )
  let output = ''
  for await (const event of job) {
    if (event.kind !== 'stdout') continue
    output += Buffer.from(event.data).toString()
    if (output === 'started\n') process.send(vm.id)
  }
  assert.fail('Expected the monitor to kill the busy client')
}

// A setup check is disposable. Loss of the installer must not leave a
// persistent, unregistered disk taking space in the participant's account.
async function interruptSetup(signal) {
  const name = 'check-' + randomUUID().slice(0, 8)
  const client = fork(import.meta.filename, ['--vm', name], {
    env: { HOME: home, PATH: process.env.PATH },
    timeout: 60000,
  })
  const done = once(client, 'exit')
  try {
    const [id] = await Promise.race([
      once(client, 'message', { signal }),
      done.then(() => assert.fail('Installer exited before its setup probe started')),
    ])
    assert.equal((await local.get(name)).id, id)
    const pid = machinePid(client.pid)
    const began = performance.now()
    assert.ok(client.kill('SIGKILL'))
    assert.deepEqual(await done, [null, 'SIGKILL'])
    for await (const _ of setInterval(750, undefined, { signal })) {
      const elapsed = (performance.now() - began) / 1000
      assert.ok(elapsed <= limits.idleSeconds + grace, 'Setup probe survived client loss')
      if ((await local.list()).sandboxes.some((vm) => vm.name === name)) continue
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
        console.log(
          'Setup VM exited and its disk was removed after SIGKILL in %s s.',
          elapsed.toFixed(1)
        )
        return
      }
    }
  } finally {
    if (client.exitCode === null && client.signalCode === null) client.kill('SIGKILL')
    await done
    const owned = (await local.list()).sandboxes.find((vm) => vm.name === name)
    if (owned) await owned.destroy({ force: true, timeoutMs: 10000 })
  }
}

// Use the full status path, including metrics, storage usage and policy verification.
async function waitForShutdown({ mission, vm, pid, began, seconds, signal }) {
  for await (const _ of setInterval(750, undefined, { signal })) {
    const status = await mission.status()
    const elapsed = (performance.now() - began) / 1000
    assert.equal(status.id, vm.id)
    assert.ok(status.verified)
    assert.ok(elapsed <= seconds + grace, 'VM exceeded its shutdown bound')
    if (status.status === 'stopped') {
      assert.ok(elapsed >= seconds - 2, 'VM stopped early')
      try {
        process.kill(pid, 0)
        continue
      } catch (error) {
        if (error.code !== 'ESRCH') throw error
      }
      assert.equal((await mission.status()).status, 'stopped')
      return elapsed.toFixed(1)
    }
    assert.ok(['running', 'draining'].includes(status.status), 'Unexpected state ' + status.status)
  }
}

async function qualify() {
  console.log('Checking Microsandbox %s on %s %s.', sdkVersion, process.platform, process.arch)
  // Request more than the real free-space budget without filling the disk.
  const freeMiB = runtime.checkDisk(0)
  assert.throws(() => runtime.checkDisk(freeMiB * 1024 ** 2), /Free at least/)
  const abort = new AbortController()
  for (const event of ['SIGINT', 'SIGTERM', 'message', 'disconnect'])
    process.once(event, () => abort.abort())
  const account = new Workspace('https://test.invalid', {
    owner: randomUUID(),
    agent: randomUUID(),
  })
  const workspace = account.register({
    slug: 'test',
    instructions: 'a'.repeat(40),
    url: 'https://test.invalid/test.git',
    guest: { workspace: true, exec: true, run: false },
  })
  const mission = new MissionVm(workspace, runtime)
  const name = workspace.record.name
  const policy = new VmPolicy(name, runtime.image, limits)
  const client = fork(import.meta.filename, ['--vm', name], {
    env: {
      HOME: home,
      PATH: process.env.PATH,
      SWARM_TOKEN: 'openswarm-test-secret',
      OPENAI_API_KEY: 'openswarm-test-secret',
      UNRELATED_HOST_VARIABLE: 'openswarm-test-secret',
    },
    timeout: 120000,
  })
  const done = once(client, 'exit')
  try {
    const [id] = await Promise.race([
      once(client, 'message', { signal: abort.signal }),
      done.then(() => assert.fail('Client exited before its guest command started')),
    ])
    const vm = await local.get(name)
    assert.equal(vm.id, id)
    State.save(workspace.vm, { id, image: runtime.image, limits, manualStop: false })
    const first = await mission.status()
    assert.equal(first.status, 'running')
    const pid = machinePid(client.pid)
    checkIsolated(pid)
    const lost = performance.now()
    assert.ok(client.kill('SIGKILL'))
    assert.deepEqual(await done, [null, 'SIGKILL'])
    const idle = await waitForShutdown({
      mission,
      vm,
      pid,
      began: lost,
      seconds: limits.idleSeconds,
      signal: abort.signal,
    })
    console.log('Idle shutdown after SIGKILL took %s s with status polling.', idle)

    runtime.checkHost(limits.memoryMiB, 0)
    const before = performance.now()
    const restarted = await local.startDetached(name)
    const boot = performance.now()
    assert.equal(restarted.id, id)
    assert.equal(restarted.ownsLifecycle, false)
    await policy.verify(restarted, local)
    await policy.capacity(restarted)
    const saved = await restarted.execWith('/bin/cat', (b) =>
      b.args(['/tmp/openswarm-lifecycle']).user('1000:1000').timeoutMilliseconds(5000)
    )
    assert.ok(saved.success)
    assert.equal(saved.stdout(), 'saved')
    console.log('Restarted the same disk in %d ms and read the draft.', Math.round(boot - before))
    const warm = await mission.status()
    console.log(
      'Allocated storage before and after restart was %d and %d bytes.',
      first.allocatedBytes,
      warm.allocatedBytes
    )

    // Keep an active execution attached beyond both runtime deadlines.
    const job = await restarted.execStreamWith('/bin/sleep', (b) =>
      b.args(['90']).user('1000:1000').timeoutMilliseconds(95000)
    )
    const exit = job.wait().then(
      (result) => result.success,
      () => false
    )
    const lifetime = await waitForShutdown({
      mission,
      vm: restarted,
      pid: machinePid(process.pid),
      began: boot,
      seconds: limits.lifetimeSeconds,
      signal: abort.signal,
    })
    assert.equal(await exit, false)
    console.log('Busy VM stopped at %s s under a %d s lifetime.', lifetime, limits.lifetimeSeconds)
    await interruptSetup(abort.signal)
  } finally {
    if (client.exitCode === null && client.signalCode === null) client.kill('SIGKILL')
    await done
    const page = await local.list()
    const owned = page.sandboxes.find((vm) => vm.name === name)
    if (owned) await owned.destroy({ force: true, timeoutMs: 10000 })
    assert.equal((await local.list()).sandboxes.length, 0)
    if (process.connected) {
      process.send('clean')
      process.disconnect()
    }
  }
}

if (process.argv.length === 4) await busyClient(process.argv[3])
else await qualify()
