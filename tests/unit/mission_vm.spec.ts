import { test } from '@japa/runner'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { NetworkPolicy, SandboxNotFoundError } from 'microsandbox'
import { digest } from '#lib/protocol'
import MissionDisk, { ConfirmedRemoval } from '#tests/helpers/mission_vm'
import ParticipantFixture from '#tests/helpers/participant_fixture'
import Arguments from '../../cli/arguments.js'
import { RequestError } from '../../cli/client.js'
import { OutcomeUnknown } from '../../cli/guest.js'
import Participant from '../../cli/participant.js'
import MissionVm, { defaults, VmPolicy } from '../../cli/sandbox.js'
import { GuestTransfer } from '../../cli/transfer.js'
import Workspace, { State } from '../../cli/workspace.js'

test.group('Mission VM policy', () => {
  test('joins with a detached persistent disk, bounded resources and only public egress', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    assert.deepEqual(disk.spec.auth, { kind: 'anonymous' })
    assert.deepEqual(disk.spec.image, { reference: disk.image, sizeMib: 20480 })
    assert.deepEqual(disk.spec.resources, {
      cpus: 2,
      maxCpus: 2,
      memoryMib: 4096,
      maxMemoryMib: 4096,
      nestedVirt: false,
    })
    assert.deepEqual(disk.spec.lifecycle, {
      ephemeral: false,
      idleTimeoutSecs: 300,
      maxDurationSecs: 7200,
    })
    assert.isTrue(disk.spec.detached)
    assert.equal(disk.spec.runtime.user, '1000:1000')
    assert.isTrue(disk.spec.network.enabled)
    assert.isTrue(disk.spec.network.dns.rebindProtection)
    assert.deepEqual(disk.spec.network.policy, NetworkPolicy.fromProfiles(['public']))
    assert.equal(State.read(join(disk.root, 'last-vm')), disk.workspace.record.id)
    assert.isTrue(disk.state.provisioned)
  })

  test('refuses to create a VM on a remote backend', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    disk.context = 'remote'
    await assert.rejects(() => disk.join(), /Remote VMs are not supported/)
    assert.equal(disk.power, 'missing')
  })

  test('a setup probe is attached and automatically removed on shutdown', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const local = await disk.ready()
    const policy = new VmPolicy(disk.name, disk.image, defaults, 'setup')
    const vm = await policy.builder(local).create()
    await policy.verify(vm, local)
    assert.isFalse(disk.spec.detached)
    assert.isTrue(disk.spec.lifecycle.ephemeral)
  })

  test('leaves a disk stopped if its settings cannot be verified', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.finish(300)
    disk.redacted = ['network']
    await assert.rejects(() => disk.mission.open('wake'), /Cannot verify local VM/)
    assert.equal(disk.power, 'stopped')
  })

  test('refuses to wake after changing {setting}')
    .with([
      { setting: 'outbound traffic', change: { network: { policy: NetworkPolicy.allowAll() } } },
      {
        setting: 'DNS rebinding protection',
        change: { network: { dns: { rebindProtection: false } } },
      },
      { setting: 'the CPU ceiling', change: { resources: { maxCpus: 8 } } },
      { setting: 'the idle timeout', change: { lifecycle: { idleTimeoutSecs: 0 } } },
      { setting: 'the lifetime', change: { lifecycle: { maxDurationSecs: 0 } } },
      { setting: 'disk persistence', change: { lifecycle: { ephemeral: true } } },
      { setting: 'the owner label', change: { labels: { openswarm: 'other' } } },
      { setting: 'the entrypoint', change: { runtime: { entrypoint: ['unexpected'] } } },
      { setting: 'the shell', change: { runtime: { shell: '/work/shell' } } },
      {
        setting: 'the image environment',
        change: { env: [{ key: 'LD_PRELOAD', value: '/work/file' }] },
      },
      { setting: 'the user', change: { runtime: { user: '0:0' } } },
      { setting: 'the image', change: { image: { reference: 'latest' } } },
      { setting: 'host mounts', change: { mounts: [{ source: '/host' }] } },
      { setting: 'guest patches', change: { patches: [{ target: '/etc' }] } },
      { setting: 'startup scripts', change: { runtime: { scripts: { start: 'unexpected' } } } },
    ])
    .run(async ({ assert, cleanup }, { change }) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      disk.finish(300)
      for (const [key, values] of Object.entries(change)) {
        Object.assign(disk.spec[key as keyof typeof change], values)
      }
      const status = await disk.mission.status()
      assert.isFalse(status.verified)
      await assert.rejects(() => disk.mission.open('wake'), /VM policy mismatch/)
      assert.equal(disk.power, 'stopped')
    })

  test('stops a boot that reports more processors than authorized', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    disk.guestCpus = 3
    await assert.rejects(() => disk.join(), /resource limits differ/)
    assert.equal(disk.power, 'stopped')
    assert.isFalse(disk.installed)
    assert.equal(disk.state.id, disk.id)
  })

  test('rejects {reason} as a resource change')
    .with([
      { reason: 'zero CPUs', change: { cpus: '0' } },
      { reason: 'fractional CPUs', change: { cpus: '1.5' } },
      { reason: 'excessive memory', change: { memory: '65GiB' } },
      { reason: 'an ambiguous unit', change: { memory: '4GB' } },
      { reason: 'disk shrinkage', change: { disk: '19GiB' } },
    ])
    .run(({ assert }, { change }) => {
      const policy = new VmPolicy('test', 'image', defaults)
      assert.throws(() => policy.resized(change), /CPUs|memory|disk/)
    })
})

test.group('Persistent mission VM', () => {
  test('concurrent joins attach to one provisioned VM', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    const other = new MissionVm(disk.workspace, disk)
    await Promise.all([disk.mission.open('join'), other.open('join')])
    const status = await other.status()
    assert.equal(status.id, disk.state.id)
    assert.equal(status.status, 'running')
    assert.isTrue(status.provisioned)
  })

  test('reports an idle disk without starting it and reuses it on demand', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.finish(300)
    const next = new MissionVm(disk.workspace, disk)
    const status = await next.status()
    assert.equal(status.status, 'stopped')
    assert.isTrue(status.verified)
    assert.deepEqual(status.tools, {
      python: '3.13',
      uv: '0.12',
      git: '2.47',
      lfs: '3.6',
      rg: '14',
    })
    assert.equal(status.remainingSeconds, 0)
    assert.equal(disk.power, 'stopped')
    await next.open('wake')
    assert.equal(disk.power, 'running')
    assert.equal(disk.state.id, status.id)
  })

  test('requires an explicit start after {reason}')
    .with([
      { reason: 'a crash', status: 'crashed', seconds: 45 },
      { reason: 'the lifetime cap', status: 'stopped', seconds: 7200 },
    ])
    .run(async ({ assert, cleanup }, { status, seconds }) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      disk.finish(seconds, status)
      await assert.rejects(() => disk.mission.open('wake'), /use openswarm vm start/)
      assert.equal(disk.power, status)
      await disk.mission.open('start')
      assert.equal(disk.power, 'running')
    })

  test('cannot join a second mission while another VM is running', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    disk.otherRunning = true
    await assert.rejects(() => disk.join(), /Another mission VM is busy/)
    assert.equal(disk.power, 'missing')
    assert.isUndefined(disk.state.id)
  })

  test('retains the stopped disk if host capacity is unavailable', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.finish(300)
    disk.hostAvailable = false
    await assert.rejects(() => disk.mission.open('wake'), /Insufficient capacity/)
    assert.equal(disk.power, 'stopped')
    assert.equal(disk.state.id, disk.id)
  })

  test('refuses a large download before requesting bytes when the host is full', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const guest = await disk.join()
    const size = 300 * 1024 * 1024
    disk.checkDisk = (needed) => {
      assert.equal(needed, size)
      throw new Error('Insufficient disk space')
    }
    const target = new GuestTransfer(guest, 'scratch/large.fits')
    await assert.rejects(
      () =>
        target.download(new URL('https://unused.invalid/'), {
          oid: '0'.repeat(64),
          size,
        }),
      /Insufficient disk space/
    )
  })

  test('stops the same disk when installed tools fail verification on wake', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.finish(300)
    disk.installed = false
    await assert.rejects(() => disk.mission.open('wake'), /Missing guest tools/)
    assert.equal(disk.power, 'stopped')
    assert.isFalse(disk.installed)
  })

  test('never recreates a missing registered disk on another join', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.power = 'missing'
    await assert.rejects(() => disk.join(), SandboxNotFoundError)
    assert.equal(disk.power, 'missing')
  })

  test('refuses another release’s guest helpers on a warm VM', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    State.save(disk.workspace.vm, { ...disk.state, helpers: '0'.repeat(64) })
    const next = new MissionVm(disk.workspace, disk)
    const changed = await next.status()
    assert.isFalse(changed.verified)
    await assert.rejects(() => next.open('wake'), /original verified OpenSwarm installation/)
    assert.equal(disk.power, 'running')
    const stopped = await next.stop()
    assert.equal(stopped.status, 'stopped')
  })

  test('an interrupted boot must finish verification before allowing work', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    State.save(disk.workspace.vm, { ...disk.state, prepared: false })
    disk.installed = false
    await assert.rejects(
      () => new MissionVm(disk.workspace, disk).open('wake'),
      /Missing guest tools/
    )
    assert.equal(disk.power, 'stopped')
    assert.isFalse(disk.state.prepared)
  })

  test('stop can interrupt setup and a late response cannot undo it', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const install = disk.provision.bind(disk)
    disk.provision = async () => {
      started.resolve()
      await resume.promise
      return install()
    }
    const opening = disk.mission.open('join')
    await started.promise
    try {
      const stopped = await new MissionVm(disk.workspace, disk).stop()
      assert.equal(stopped.status, 'stopped')
    } finally {
      resume.resolve()
    }
    await assert.rejects(() => opening, /session changed/)
    assert.isTrue(disk.state.manualStop)
    assert.isNotTrue(disk.state.provisioned)
    await assert.rejects(() => disk.mission.open('join'), /stopped manually/)
    disk.installed = false
    await disk.mission.open('start')
    assert.isTrue(disk.state.prepared)
    assert.isFalse(disk.workspace.record.joined)
  })

  test('refuses to resume an image from a different release', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.finish(300)
    State.save(disk.workspace.vm, { ...disk.state, image: 'other-release' })
    await assert.rejects(() => disk.mission.open('start'), /Guest image changed/)
    assert.equal(disk.power, 'stopped')
  })

  test('preserves a running VM when the {field} was replaced')
    .with([{ field: 'registered name' }, { field: 'immutable ID' }])
    .run(async ({ assert, cleanup }, { field }) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      if (field === 'registered name') disk.register('os-' + 'b'.repeat(24))
      else disk.id = 'local:2'
      await assert.rejects(() => disk.mission.stop(), /VM identity changed/)
      assert.equal(disk.power, 'running')
      assert.isFalse(disk.state.manualStop)
    })

  test('reconciles an interrupted resize only on the next explicit start', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    await assert.rejects(() => disk.mission.configure({ memory: '2GiB' }), /Stop this VM/)
    await disk.mission.stop()
    disk.loseResizeReply = true
    await assert.rejects(() => disk.mission.configure({ memory: '2GiB' }), /Disconnected/)
    const status = await disk.mission.status()
    assert.equal(status.limits.memoryMiB, 2048)
    assert.equal(disk.state.changes?.memoryMiB, 2048)
    assert.equal(disk.state.limits.memoryMiB, 4096)
    await disk.mission.open('start')
    assert.equal(disk.state.limits.memoryMiB, 2048)
    assert.isUndefined(disk.state.changes)
  })
})

test.group('Confirmed mission VM removal', () => {
  test('removing the default leaves the remaining mission selectable and a replacement unselected', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const { workspace, root } = disk
    const { api, owner, slug } = workspace.record
    const registry = new Workspace(api, { owner, agent: workspace.agent }, root)
    const { mission } = new ParticipantFixture(cleanup)
    const other = new MissionDisk(cleanup, mission, disk)
    await other.join()
    await disk.join()
    registry.setDefault(workspace.record)
    assert.equal(registry.resolve().record.name, disk.name)
    const vm = new ConfirmedRemoval(workspace, disk)
    await vm.remove(disk.id, async () => {})
    assert.isNull(registry.list().default)
    assert.equal(registry.resolve().record.name, other.name)
    const replacement = new MissionDisk(cleanup, undefined, disk)
    await replacement.join()
    assert.isNull(registry.list().default)
    assert.throws(() => registry.resolve(), /Specify --mission/)
    assert.equal(registry.resolve(slug).record.name, replacement.name)
  })

  test('wakes an idle disk before removal', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    const previous = disk.state.run
    disk.finish(300)
    const vm = new ConfirmedRemoval(disk.workspace, disk)
    const result = await vm.remove(disk.id, async () => {
      assert.equal(disk.power, 'running')
      assert.notEqual(disk.state.run, previous)
    })
    assert.deepEqual(result, { removed: disk.id })
    assert.equal(disk.power, 'missing')
  })

  test('requires an explicit restart for removal after {reason}')
    .with([{ reason: 'manual stop' }, { reason: 'lifetime expiry' }])
    .run(async ({ assert, cleanup }, { reason }) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      if (reason === 'manual stop') await disk.mission.stop()
      else disk.finish(7200)
      const vm = new ConfirmedRemoval(disk.workspace, disk)
      await assert.rejects(
        () => vm.remove(disk.id, async () => assert.fail('Unexpected inspection')),
        /openswarm vm start/
      )
      assert.equal(disk.power, 'stopped')
      assert.equal(disk.state.id, disk.id)
    })

  test('allows inspection after {action} when checkout failed before creating files')
    .with([{ action: 'release' }, { action: 'lease expiry' }])
    .run(async ({ assert, cleanup }, { action }) => {
      const fixture = new ParticipantFixture(cleanup)
      const { api, mission, lease } = fixture
      const disk = new MissionDisk(cleanup, mission)
      await disk.join()
      const { id, generation } = lease
      const resume = new Participant(api, disk.workspace, mission, Arguments.parse(['resume', id]))
      Object.assign(resume, { vm: disk.mission })
      await assert.rejects(() => resume.dispatch(), OutcomeUnknown)
      assert.isFalse(disk.workspace.state(id).ready)
      const vm = new ConfirmedRemoval(disk.workspace, disk)
      const remove = () => vm.remove(disk.id, async () => assert.equal(disk.power, 'running'))
      await assert.rejects(remove, /Resolve outstanding work/)
      if (action === 'release') {
        fixture.post('/attempts/' + id + '/release', { generation }, () => ({
          id,
          generation,
          outcome: 'released',
          expiresAt: lease.expiresAt,
        }))
      } else {
        fixture.resumeError = new RequestError(409, 'lease_lost')
      }
      const input = Arguments.parse([action === 'release' ? 'release' : 'status', '--attempt', id])
      await new Participant(api, disk.workspace, mission, input).dispatch()
      assert.deepEqual(await remove(), { removed: disk.id })
      assert.equal(disk.power, 'missing')
    })

  test('finishes archiving after the SDK deleted the confirmed disk but lost the reply', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.loseDestroyReply = true
    const vm = new ConfirmedRemoval(disk.workspace, disk)
    const inspect = async () => assert.equal(disk.power, 'running')
    await assert.rejects(() => vm.remove(disk.id, inspect), /Disconnected after removing/)
    assert.equal(disk.power, 'missing')
    assert.isTrue(existsSync(disk.workspace.directory))
    const retry = new MissionVm(disk.workspace, disk)
    await assert.rejects(() => retry.remove('different', inspect), /exact VM ID/)
    assert.deepEqual(await retry.remove(disk.id, inspect), { removed: disk.id })
    assert.isFalse(existsSync(disk.workspace.directory))
  })

  test('preserves the registration when a disk vanished without confirmation', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.power = 'missing'
    await assert.rejects(
      () => disk.mission.remove(disk.id, async () => assert.fail('Unexpected inspection')),
      SandboxNotFoundError
    )
    assert.equal(disk.state.id, disk.id)
  })

  test('vm remove preserves a draft edited {when} confirmation')
    .with([{ when: 'before' }, { when: 'during' }])
    .run(async ({ assert, cleanup }, { when }) => {
      const f = new ParticipantFixture(cleanup)
      const { api, mission, lease } = f
      f.get('/attempts/' + lease.id + '/settlement', () => ({
        id: lease.id,
        generation: lease.generation,
        settled: true,
      }))
      const disk = new MissionDisk(cleanup, mission)
      await disk.join()
      const { workspace, id } = disk
      State.save(workspace.path(lease.id), {
        ...lease,
        workspace: workspace.record.id,
        agent: workspace.agent,
        outcome: 'released',
        ready: true,
      })
      const draft = { attempt: lease.id, text: '{}' }
      disk.draft = draft
      State.save(join(workspace.directory, 'draft-' + lease.id), {
        base: lease.base,
        tracked: true,
        hashes: { 'swarm.json': digest(draft.text) },
      })
      const vm = new ConfirmedRemoval(workspace, disk)
      const edited = '{"summary":"unpublished changes"}'
      if (when === 'before') draft.text = edited
      if (when === 'during') disk.finish(300)
      vm.onPrompt = () => {
        if (when === 'before') throw new Error('Already dirty at confirmation')
        draft.text = edited
      }
      const input = Arguments.parse(['vm', 'remove', id])
      const participant = new Participant(api, workspace, mission, input)
      Object.assign(participant, { vm })
      await assert.rejects(() => participant.dispatch(), /Unpublished work in/)
      assert.equal(disk.power, 'running')
      assert.equal(disk.draft.text, edited)
      assert.equal(disk.state.id, id)
      workspace.check(mission)
      disk.power = 'missing'
      await assert.rejects(() => participant.dispatch(), SandboxNotFoundError)
    })

  test('leaves no removal authorization when {change} at confirmation')
    .with([
      { change: 'the participant cancels', error: /Cancelled/ },
      { change: 'the disk changes', error: /identity changed/ },
    ])
    .run(async ({ assert, cleanup }, { change, error }) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      const { id } = disk
      const vm = new ConfirmedRemoval(disk.workspace, disk)
      vm.onPrompt = () => {
        if (change === 'the participant cancels') throw new Error('Cancelled')
        disk.id = 'local:2'
      }
      const inspect = async () => assert.equal(disk.power, 'running')
      await assert.rejects(() => vm.remove(id, inspect), error)
      assert.equal(disk.power, 'running')
      disk.power = 'missing'
      await assert.rejects(() => disk.mission.remove(id, inspect), SandboxNotFoundError)
      assert.equal(disk.state.id, id)
    })

  test('preserves the registration when {change} after a lost removal reply')
    .with([
      { change: 'the original ID is still listed' },
      { change: 'the registered name is still listed' },
      { change: 'the saved name changed' },
      { change: 'the boot changed' },
      { change: 'another disk has the registered name' },
    ])
    .run(async ({ assert, cleanup }, { change }) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      disk.loseDestroyReply = true
      const { id, name } = disk
      const vm = new ConfirmedRemoval(disk.workspace, disk)
      const inspect = async () => assert.equal(disk.power, 'running')
      await assert.rejects(() => vm.remove(id, inspect), /Disconnected after removing/)
      if (change === 'the original ID is still listed') disk.listed = { id, name: 'other' }
      if (change === 'the registered name is still listed') disk.listed = { id: 'other', name }
      if (change === 'the saved name changed') disk.register('os-' + 'b'.repeat(24))
      if (change === 'the boot changed')
        State.save(disk.workspace.vm, { ...disk.state, run: 'other' })
      if (change === 'another disk has the registered name') {
        disk.id = 'local:2'
        disk.power = 'running'
      }
      const retry = new MissionVm(disk.workspace, disk)
      await assert.rejects(() => retry.remove(id, inspect), /Cannot verify|identity changed/)
      assert.equal(disk.state.id, id)
    })
})

test.group('Local VM shutdown', () => {
  test('allows offline stop and blocks automatic wake across CLI sessions', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const guest = await disk.join()
    disk.hostAvailable = false
    const result = await disk.mission.stop()
    assert.equal(result.status, 'stopped')
    const next = new MissionVm(disk.workspace, disk)
    await assert.rejects(() => next.open('wake'), /stopped manually/)
    assert.isTrue(disk.state.manualStop)
    disk.hostAvailable = true
    await next.open('start')
    assert.isFalse(disk.state.manualStop)
    await assert.rejects(() => guest.run(['pwd']), /VM session changed/)
  })

  test('invalidates a stale handle when a stop and restart have the same timestamp', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    const previous = await disk.join()
    await disk.mission.stop()
    disk.updated = disk.state.startedAt! - 1000
    await disk.mission.open('start')
    await assert.rejects(() => previous.run(['pwd']), /VM session changed/)
  })

  test('finishes a hung shutdown for the same draining VM', async ({ assert, cleanup }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.timeout = 'draining'
    const result = await disk.mission.stop()
    assert.equal(result.status, 'stopped')
    assert.equal(result.id, disk.state.id)
    assert.isTrue(disk.state.manualStop)
  })

  test('does not force-stop a {$self} VM after a timeout')
    .with(['replaced', 'restarted'] as const)
    .run(async ({ assert, cleanup }, kind) => {
      const disk = new MissionDisk(cleanup)
      await disk.join()
      disk.timeout = kind
      await assert.rejects(() => disk.mission.stop(), /run changed while stopping/)
      assert.notEqual(disk.power, 'stopped')
      assert.isTrue(disk.state.manualStop)
    })

  test('reports an unresolved shutdown instead of discarding the disk', async ({
    assert,
    cleanup,
  }) => {
    const disk = new MissionDisk(cleanup)
    await disk.join()
    disk.timeout = 'unresolved'
    await assert.rejects(() => disk.mission.stop(), /Shutdown unresolved/)
    assert.isTrue(disk.state.manualStop)
    disk.timeout = undefined
    const retry = await disk.mission.stop()
    assert.equal(retry.status, 'stopped')
    assert.equal(retry.id, disk.state.id)
  })
})
