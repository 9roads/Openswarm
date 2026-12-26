import { test } from '@japa/runner'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable, Writable } from 'node:stream'
import type { ExecHandle } from 'microsandbox'
import ParticipantFixture from '#tests/helpers/participant_fixture'
import Arguments from '../../cli/arguments.js'
import { GuestTerminal, OutcomeUnknown } from '../../cli/guest.js'
import Workspace, { State } from '../../cli/workspace.js'

test.group('Standalone command line', () => {
  test('help works in an empty directory without credentials, Git, the API or a runtime', ({
    assert,
    cleanup,
  }) => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'standalone-'))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        import.meta.resolve('@poppinss/ts-exec'),
        join(import.meta.dirname, '../../cli/openswarm.ts'),
        '--help',
        '--json',
      ],
      {
        cwd: home,
        env: { HOME: home, PATH: '', SWARM_API: 'invalid', MSB_BACKEND: 'unavailable' },
        encoding: 'utf8',
        timeout: 8000,
      }
    )
    assert.equal(child.status, 0, child.stderr)
    const result = JSON.parse(child.stdout)
    assert.equal(result.schemaVersion, 1)
    assert.include(result.usage, 'openswarm')
    assert.include(result.notes.join(' '), 'openswarm decide')
    assert.isFalse(existsSync(join(home, '.local')))
    assert.isFalse(existsSync(join(home, '.openswarm')))
  })

  test('preserves every argument after {boundary}')
    .with([
      { boundary: 'exec --', prefix: ['exec', '--', 'git'] },
      { boundary: 'run script', prefix: ['run', 'research/a.py'] },
    ])
    .run(({ assert }, { prefix }) => {
      const literal = [
        '--json',
        '--help',
        '--agent',
        'guest',
        '--',
        '--attempt',
        'other',
        'a b',
        '$(literal)',
        "x'y",
        '-',
        '',
      ]
      const id = randomUUID()
      const { args, flags } = Arguments.parse([
        '--agent',
        'research-1',
        '--mission',
        'test',
        '--attempt',
        id,
        '--timeout',
        '15',
        ...prefix,
        ...literal,
      ])
      assert.deepEqual(args, [prefix.at(-1), ...literal])
      assert.deepEqual(
        { ...flags },
        { agent: 'research-1', mission: 'test', attempt: id, timeout: '15' }
      )
    })

  test('an agent name cannot be a relative path', ({ assert }) => {
    assert.throws(() => Arguments.parse(['--agent', '../alpha', 'workspace']), /agent name/)
  })

  test('rejects {why} before dispatch')
    .with([
      { why: 'duplicate selectors', argv: ['--mission', 'test', 'status', '--mission', 'other'] },
      { why: 'two profiles', argv: ['--agent', 'a', 'login', '--agent', 'b'] },
      { why: 'an empty profile', argv: ['--agent=', 'login'] },
      { why: 'a case-insensitive alias', argv: ['--agent', 'Alpha', 'workspace'] },
      { why: 'a large profile name', argv: ['--agent', 'a'.repeat(33), 'vm', 'stop'] },
      { why: 'a per-agent VM limit', argv: ['vm', 'limit', '2'] },
      {
        why: 'ambiguous source and worktree',
        argv: ['--attempt', randomUUID(), '--source', 'a'.repeat(40), 'read', 'a'],
      },
      { why: 'partial source hashes', argv: ['--source', '01234', 'read', 'a'] },
      { why: 'two resume targets', argv: ['--attempt', randomUUID(), 'resume', randomUUID()] },
      {
        why: 'a receipt labeled with an unrelated attempt',
        argv: ['--attempt', randomUUID(), 'status', randomUUID()],
      },
      { why: 'host directories', argv: ['join', 'test', '--dir', '/tmp'] },
      { why: 'execution without separator', argv: ['exec', 'python3', 'file'] },
      {
        why: 'a command longer than the ceiling',
        argv: ['--timeout', '901', 'run', 'research/a.py'],
      },
      { why: 'a broad clean', argv: ['clean'] },
      { why: 'a memory increase outside config', argv: ['vm', 'start', '--memory', '8GiB'] },
      { why: 'a patch that asks for a host path', argv: ['patch', '/tmp/file'] },
      { why: 'a replacement without a digest', argv: ['edit', 'research/file.py'] },
      { why: 'a non-UUID attempt', argv: ['--attempt', '../x', 'status'] },
      { why: 'a publication option on an unrelated command', argv: ['release', '--complete'] },
    ])
    .run(({ assert }, { argv }) => assert.throws(() => Arguments.parse(argv)))

  test('a mission receipt must match its requested ID and leaves the attempt alone', async ({
    assert,
    cleanup,
  }) => {
    const f = new ParticipantFixture(cleanup)
    const id = randomUUID()
    const other = randomUUID()
    const before = f.state
    const receipt = { id, oid: 'd'.repeat(40), state: 'published' }
    f.get('/pushes/' + id, () => receipt)
    f.get('/pushes/' + other, () => receipt)
    assert.deepEqual(await f.dispatch('status', id), receipt)
    await assert.rejects(() => f.dispatch('status', other), /Unexpected receipt identity/)
    assert.deepEqual(f.state, before)
    assert.equal(f.power, 'stopped')
  })
})

test.group('Registered workspaces', () => {
  test('an explicit attempt takes priority over a default but conflicts with another explicit mission', ({
    assert,
    cleanup,
  }) => {
    const { project, lease, mission } = new ParticipantFixture(cleanup)
    const { record, agent, stateRoot } = project
    const registry = new Workspace(record.api, { owner: record.owner, agent }, stateRoot)
    const neptune = registry.register({
      ...mission,
      slug: 'neptune',
      repo: 'test/neptune',
      url: 'https://git.example.test/test/neptune.git',
    })
    assert.throws(() => registry.resolve(), /Specify --mission/)
    registry.setDefault(neptune.record)
    assert.equal(registry.resolve().record.slug, 'neptune')
    assert.equal(registry.resolve(undefined, lease.id).record.slug, mission.slug)
    assert.throws(() => registry.resolve('neptune', lease.id), /Conflicting/)
  })

  test('a different {scope} cannot inherit the selected mission or attempt')
    .with([{ scope: 'origin' }, { scope: 'owner' }, { scope: 'profile' }])
    .run(({ assert, cleanup }, { scope }) => {
      const { project, lease } = new ParticipantFixture(cleanup)
      const { record, agent, stateRoot } = project
      const { owner, api } = record
      const account = new Workspace(api, { owner, agent }, stateRoot)
      account.setDefault(record)
      const other = new Workspace(
        scope === 'origin' ? 'https://other.example.test' : api,
        { owner: scope === 'owner' ? randomUUID() : owner, agent },
        stateRoot,
        scope === 'profile' ? 'second' : undefined
      )
      assert.isNull(other.list().default)
      assert.isEmpty(other.list().workspaces)
      assert.throws(() => other.resolve(undefined, lease.id), /Unknown local attempt/)
    })

  test('named and unnamed sessions share the mission VM registration', ({ assert, cleanup }) => {
    const { project, mission } = new ParticipantFixture(cleanup)
    const { api, owner } = project.record
    const named = new Workspace(api, { owner, agent: randomUUID() }, project.stateRoot, 'alpha')
    const joined = named.register(mission)
    assert.equal(joined.record.id, project.record.id)
    assert.equal(joined.record.name, project.record.name)
    assert.equal(joined.vm, project.vm)
    assert.isFalse(named.list().workspaces[0].joined)
  })

  test('an interrupted journal creation cannot complete a named join', ({ assert, cleanup }) => {
    const { project, mission } = new ParticipantFixture(cleanup)
    const { api, owner } = project.record
    const named = new Workspace(api, { owner, agent: randomUUID() }, project.stateRoot, 'alpha')
    State.privateDirectory(join(project.directory, 'agent-alpha'))
    const pending = named.register(mission)
    assert.isFalse(named.list().workspaces[0].joined)
    assert.isTrue(project.joined)
    pending.completeJoin()
    assert.isTrue(named.list().workspaces[0].joined)
    assert.isTrue(named.register(mission).joined)
  })

  test('a shared disk keeps defaults and attempt selection local to the agent', ({
    assert,
    cleanup,
  }) => {
    const owner = new ParticipantFixture(cleanup)
    const alpha = owner.sibling('alpha')
    const beta = owner.sibling('beta')
    const { record, stateRoot } = alpha.project
    const registry = (session: ParticipantFixture) =>
      new Workspace(
        record.api,
        { owner: record.owner, agent: session.project.agent },
        stateRoot,
        session.project.profile
      )
    registry(alpha).setDefault(record)
    assert.isNull(registry(beta).list().default)
    assert.deepEqual(
      registry(beta)
        .list()
        .workspaces[0].attempts.map((row) => row.id),
      [beta.lease.id]
    )
    assert.throws(
      () => registry(beta).resolve(record.slug, alpha.lease.id),
      /Unknown local attempt/
    )
  })

  test('renewing the login keeps a named agent’s handoff but never transfers its lease', ({
    assert,
    cleanup,
  }) => {
    const alpha = new ParticipantFixture(cleanup).sibling('alpha')
    const { record, agent, stateRoot } = alpha.project
    const { api, owner, slug } = record
    new Workspace(api, { owner, agent }, stateRoot, 'alpha').setDefault(record)
    alpha.project.handoff(alpha.lease.id, 'private note')
    const replacement = new Workspace(api, { owner, agent: randomUUID() }, stateRoot, 'alpha')
    assert.equal(replacement.list().default, slug)
    assert.equal(replacement.resolve().handoff(alpha.lease.id), 'private note')
    assert.throws(() => replacement.resolve().choose(alpha.lease.id), /another device/)
  })

  test('a second worktree requires an explicit selection', ({ assert, cleanup }) => {
    const { project, state } = new ParticipantFixture(cleanup)
    const id = randomUUID()
    State.save(project.path(id), { ...state, id })
    assert.throws(() => project.choose(), /Select --attempt/)
    assert.equal(project.choose(id).id, id)
  })

  test('a redirected parent cannot create state outside the installation', ({
    assert,
    cleanup,
  }) => {
    const root = mkdtempSync(join(realpathSync(tmpdir()), 'registry-'))
    cleanup(() => rmSync(root, { recursive: true, force: true }))
    const other = join(root, 'other')
    mkdirSync(other)
    symlinkSync(other, join(root, 'state'))
    assert.throws(
      () => State.privateDirectory(join(root, 'state', 'workspaces')),
      /private OpenSwarm/
    )
    assert.isFalse(existsSync(join(other, 'workspaces')))
  })
})

test.group('Guest terminal forwarding', () => {
  test('preserves split UTF-8 and escapes terminal controls only on the interactive {kind}')
    .with([{ kind: 'stdout' }, { kind: 'stderr' }])
    .run(async ({ assert }, { kind }) => {
      const screen = Object.assign(new PassThrough(), { isTTY: true })
      const pipe = new PassThrough()
      const outputs = kind === 'stdout' ? [screen, pipe] : [pipe, screen]
      const bytes = Buffer.concat([
        Buffer.from('Δ\t🔭\n\u001b]52;c;test\u0007\u009b\u202e\r'),
        Buffer.from([255, 0, 0xc3]),
      ])
      const job = {
        async takeStdin() {
          return { async close() {} }
        },
        async *[Symbol.asyncIterator]() {
          for (const byte of bytes) {
            yield { kind: 'stdout', data: Buffer.of(byte) }
            yield { kind: 'stderr', data: Buffer.of(byte) }
          }
          yield { kind: 'exited', code: 0 }
        },
      } as unknown as ExecHandle
      const terminal = new GuestTerminal(
        Readable.from([]),
        outputs[0],
        outputs[1],
        new EventEmitter()
      )
      assert.equal(await terminal.forward(job, 1, 2000), 0)
      assert.equal(
        screen.read().toString(),
        'Δ\t🔭\n\\u001b]52;c;test\\u0007\\u009b\\u202e\\u000d�\\u0000�'
      )
      assert.deepEqual(pipe.read(), bytes)
    })

  test('a {stop} without a guest exit keeps the operation unresolved')
    .with([
      { stop: 'timeout', code: 124 },
      { stop: 'SIGTERM', code: 130 },
      { stop: 'SIGINT', code: 130 },
    ])
    .timeout(5000)
    .run(async ({ assert, cleanup }, { stop, code }) => {
      const participant = new ParticipantFixture(cleanup)
      const events = new EventEmitter()
      const pending = Promise.withResolvers<never>()
      const job = {
        async takeStdin() {
          return { async close() {} }
        },
        async signal() {
          throw new Error('Disconnected')
        },
        async kill() {
          if (stop === 'SIGTERM') return pending.promise
          throw new Error('Disconnected')
        },
        async *[Symbol.asyncIterator]() {
          yield { kind: 'stdout', data: Buffer.of(65) }
          if (stop !== 'timeout') events.emit(stop)
          if (stop === 'SIGINT') throw new Error('Connection lost after interrupt')
          await pending.promise
        },
      } as unknown as ExecHandle
      const terminal = new GuestTerminal(
        Readable.from([]),
        new PassThrough(),
        new PassThrough(),
        events
      )
      participant.execute = () => terminal.forward(job, 1, 50)
      const failure = await participant
        .dispatch('exec', '--', 'cat')
        .catch((error: unknown) => error)
      assert.instanceOf(failure, OutcomeUnknown)
      assert.equal((failure as OutcomeUnknown).exitCode, code)
      const operation = participant.project.operation
      assert.equal(operation?.target, participant.lease.id)
      await assert.rejects(() => participant.dispatch('exec', '--', 'cat'), /Unresolved exec/)
      assert.deepEqual(participant.project.operation, operation)
      assert.isEmpty(events.eventNames())
    })

  test('a stalled {kind} pipe releases the workspace on {stop}')
    .with([
      { kind: 'stdout', stop: 'timeout', code: 124 },
      { kind: 'stderr', stop: 'SIGINT', code: 130 },
      { kind: 'stdout', stop: 'SIGTERM', code: 130 },
    ])
    .run(async ({ assert, cleanup }, { kind, stop, code }) => {
      const participant = new ParticipantFixture(cleanup)
      const events = new EventEmitter()
      const blocked = new Writable({
        highWaterMark: 1,
        write() {
          if (stop === 'timeout') return
          queueMicrotask(() => events.emit(stop))
        },
      })
      const free = new PassThrough()
      const output = kind === 'stdout' ? blocked : free
      const error = kind === 'stderr' ? blocked : free
      const stopped = Promise.withResolvers<number>()
      const job = {
        async takeStdin() {
          return { async close() {} }
        },
        async signal(value: number) {
          if (value !== 2) throw new Error('Unsupported guest signal')
          stopped.resolve(130)
        },
        async kill() {
          stopped.resolve(137)
        },
        async *[Symbol.asyncIterator]() {
          yield { kind, data: Buffer.alloc(64) }
          yield { kind: 'exited', code: await stopped.promise }
        },
      } as unknown as ExecHandle
      const terminal = new GuestTerminal(Readable.from([]), output, error, events)
      participant.execute = () => terminal.forward(job, 1, 100)
      const run = () => participant.dispatch('--attempt', participant.lease.id, 'exec', '--', 'cat')
      const result = await run()
      assert.equal(result, code)
      assert.isTrue(blocked.destroyed)
      assert.equal(await stopped.promise, stop === 'timeout' ? 137 : 130)
      assert.isEmpty(events.eventNames())
      participant.execute = async () => 0
      assert.equal(await run(), 0)
    })
})
