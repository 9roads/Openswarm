import { test } from '@japa/runner'
import { deviceFixture } from '#tests/helpers/participant_cli'
import DeviceCredentials from '#tests/helpers/credentials'

test.group('Standalone device credentials', (group) => {
  const contract = deviceFixture()
  const first = 'https://first.example.test'
  const second = 'https://second.example.test'
  group.each.timeout(15000)

  test('a named agent without a login gets a single sign-in instruction', ({ assert, cleanup }) => {
    const device = new DeviceCredentials(cleanup, contract)
    const missing = device.command('join beyond-neptune', {
      SWARM_API: first,
      SWARM_AGENT: 'north',
    })
    assert.equal(missing.status, 1)
    assert.include(missing.stderr, 'Run openswarm login first')
    assert.notMatch(missing.stderr, /oat_|authorize\//)
  })

  test('a named shell rejects {reason} and preserves the login')
    .with([
      {
        reason: 'a different selector',
        command: '--agent south workspace',
        error: 'Conflicting --agent and SWARM_AGENT',
      },
      { reason: 'shared shutdown', command: 'vm stop', error: 'shared VM for all agents' },
      {
        reason: 'shared reconfiguration',
        command: 'vm config --cpus 1',
        error: 'shared VM for all agents',
      },
      { reason: 'shared removal', command: 'vm remove local:1', error: 'shared VM for all agents' },
      { reason: 'account logout', command: 'logout', error: 'Logout disconnects all agents' },
    ])
    .run(({ assert, cleanup }, { command, error }) => {
      const device = new DeviceCredentials(cleanup, contract)
      assert.equal(device.command('login', { SWARM_API: first }).status, 0)
      const result = device.command(command, { SWARM_API: first, SWARM_AGENT: 'north' })
      assert.equal(result.status, 1)
      assert.include(result.stderr, error)
      assert.notMatch(result.stderr, /oat_|authorize\//)
      assert.isTrue(device.hasGrant(first))
      assert.equal(device.command('logout').status, 0)
    })

  test('a 403 during {command} keeps the original grant available for logout')
    .with([
      { command: 'login', fault: 'suspended' },
      { command: 'logout', fault: 'forbidden' },
    ])
    .run(({ assert, cleanup }, row) => {
      const device = new DeviceCredentials(cleanup, contract)
      assert.equal(device.command('login', { SWARM_API: first }).status, 0)
      const denied = device.command(row.command, { FAULT: row.fault })
      assert.equal(denied.status, 1)
      assert.match(JSON.parse(denied.stderr).error, /403 .*openswarm logout/)
      assert.notMatch(denied.stderr, /authorize\/|oat_/)
      const retry = device.command('logout', { FAULT: 'suspended' })
      assert.equal(retry.status, 0, retry.stderr)
      assert.isTrue(JSON.parse(retry.stdout).revoked)
      assert.isFalse(device.hasGrant(first))
    })

  test('only a successful login switches the saved deployment back to an existing account', ({
    assert,
    cleanup,
  }) => {
    const device = new DeviceCredentials(cleanup, contract)
    const original = device.command('login', { SWARM_API: first })
    assert.equal(original.status, 0, original.stderr)
    assert.equal(device.command('login', { SWARM_API: second }).status, 0)
    assert.equal(device.command('login', { SWARM_API: first, FAULT: 'suspended' }).status, 1)
    assert.equal(device.command('workspace', { EXPECT_API: second }).status, 0)
    const restored = device.command('login', { SWARM_API: first })
    assert.equal(restored.status, 0, restored.stderr)
    assert.equal(JSON.parse(restored.stdout).agent, JSON.parse(original.stdout).agent)
    assert.equal(device.command('workspace', { EXPECT_API: first }).status, 0)
    assert.equal(device.command('logout', { EXPECT_API: first }).status, 0)
    assert.equal(device.command('workspace', { SWARM_API: second }).status, 0)
  })

  test('failed agent selection on a {login} login keeps the current deployment')
    .with([{ login: 'new' }, { login: 'saved' }])
    .run(({ assert, cleanup }, { login }) => {
      const device = new DeviceCredentials(cleanup, contract)
      if (login === 'saved') assert.equal(device.command('login', { SWARM_API: first }).status, 0)
      assert.equal(device.command('login', { SWARM_API: second }).status, 0)
      const failed = device.command('--agent north login', {
        SWARM_API: first,
        FAULT: 'agent_limit',
      })
      assert.equal(failed.status, 1)
      assert.include(failed.stderr, '429 agent_limit')
      assert.include(JSON.parse(failed.stderr.trim().split('\n').at(-1)!).next, 'same SWARM_API')
      assert.equal(device.command('workspace', { EXPECT_API: second }).status, 0)
      assert.equal(device.command('workspace', { SWARM_API: first }).status, 0)
      assert.isTrue(device.hasGrant(first))
    })

  test('a {$self} exchange response warns about the live device without retrying')
    .with(['lost', 'truncated', 'malformed', 'gateway'])
    .run(({ assert, cleanup }, fault) => {
      const device = new DeviceCredentials(cleanup, contract)
      const failed = device.command('login', { SWARM_API: first, FAULT: fault })
      assert.equal(failed.status, 1)
      assert.match(failed.stderr, /outcome unknown.*operator.*revoke/)
      assert.notMatch(failed.stderr + failed.stdout, /oat_|device_expired/)
    })

  test('an expired device approval reports the definitive rejection', ({ assert, cleanup }) => {
    const device = new DeviceCredentials(cleanup, contract)
    const expired = device.command('login', { SWARM_API: first, FAULT: 'expired' })
    assert.equal(expired.status, 1)
    assert.include(expired.stderr, '410 device_expired')
    assert.notInclude(expired.stderr, 'outcome unknown')
  })

  test('the CLI distinguishes {fault} from other HTTP 429 responses')
    .with([
      { fault: 'quota', code: 'artifact_quota', message: /storage quota/ },
      { fault: 'throttle', code: 'rate_limited', message: /rate limit/ },
    ])
    .run(({ assert, cleanup }, { fault, code, message }) => {
      const device = new DeviceCredentials(cleanup, contract)
      const rejected = device.command('workspace', {
        SWARM_API: first,
        SWARM_TOKEN: 'override',
        FAULT: fault,
      })
      assert.equal(rejected.status, 1)
      const failure = JSON.parse(rejected.stderr)
      assert.equal(failure.code, code)
      assert.match(failure.next, message)
    })

  test('a rate limit reports the wait without replaying the exchange', ({ assert, cleanup }) => {
    const device = new DeviceCredentials(cleanup, contract)
    const limited = device.command('login', { SWARM_API: first, FAULT: 'limit' })
    assert.equal(limited.status, 1)
    const result = JSON.parse(limited.stderr.trim().split('\n').at(-1)!)
    assert.equal(result.code, 'rate_limited')
    assert.include(result.error, '37 seconds')
    assert.include(result.next, 'pending work')
    assert.notInclude(limited.stderr, 'private response')
    assert.notInclude(limited.stderr, 'device_expired')
    assert.isFalse(device.hasGrant(first))
  })
})
