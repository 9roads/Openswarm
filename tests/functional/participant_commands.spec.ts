import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import Installation from '#tests/helpers/installation'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import editor from '#config/editor'
import participant from '#config/participant'
import { begin, connect, submitAgent } from '#tests/helpers/agent_connections'
import BeyondPilot, { api, mission } from '#tests/helpers/beyond'
import { participantOrigin, runParticipant } from '#tests/helpers/credentials'
import { deviceIdentity } from '#tests/helpers/screening'
import { registration } from '#tests/helpers/participant_cli'

test.group('Standalone participant commands', (group) => {
  group.each.setup(async ({ context }) => {
    context.beyond = new BeyondPilot(context.client)
    return context.beyond.setup()
  })

  test('a site installation can update before reading the current instructions', async ({
    assert,
    cleanup,
    beyond: f,
  }) => {
    const fixture = new Installation(cleanup)
    const origin = participantOrigin()
    // Model a previous site install without provisioning a real VM.
    fixture.changeSkill('Previous agent instructions')
    const previous = fixture.installLocalRelease()
    const file = join(previous, 'release.json')
    const receipt = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...receipt, origin, setup: true }))
    const { token } = await f.user()
    const identity = await deviceIdentity(f, token)
    const info = await f.request(api, token)
    registration(join(fixture.home, '.local/state/openswarm'), origin, identity.owner, info.body())
    const run = async (...args: string[]) => {
      const { stdout } = await promisify(execFile)(
        join(fixture.bin, 'openswarm'),
        [...args, '--json'],
        {
          env: { HOME: fixture.home, PATH: '', SWARM_API: origin, SWARM_TOKEN: token },
        }
      )
      return JSON.parse(stdout)
    }
    assert.containSubset(await run('update', '--check'), { available: true, updated: false })
    await assert.rejects(() => run('decide'), /cli_update_required/)
    assert.containSubset(await run('update'), { updated: true, installed: participant.release })
    assert.notEqual(realpathSync(fixture.current), previous)
    assert.equal(
      readFileSync(join(fixture.current, 'openswarm/SKILL.md'), 'utf8'),
      readFileSync('cli/openswarm/SKILL.md', 'utf8')
    )
    await assert.rejects(() => run('decide'), /mission_updated/)
    assert.containSubset(await run('update'), { updated: false, available: false })
  }).timeout(30000)

  test('the CLI reads only the selected agent’s pending receipt on one login', async ({
    assert,
    cleanup,
    beyond: f,
  }) => {
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'participant-commands-'))
    cleanup(() => rmSync(home, { recursive: true, force: true }))
    cleanup(async () => {
      await db.rawQuery('TRUNCATE users,missions CASCADE')
    })
    editor.screening.add(mission)
    const { token } = await f.user()
    const { owner } = await deviceIdentity(f, token)
    const north = await connect(f, token, 'north')
    await connect(f, token, 'south')
    const info = await f.request(api, token)
    info.assertStatus(200)
    const root = join(home, '.local/state/openswarm')
    registration(root, participantOrigin(), owner, info.body(), ['north', 'south'])
    const { receipt } = await submitAgent(f, token, north, await begin(f, token, north))
    receipt.assertStatus(202)
    const { id } = receipt.body()
    const { stdout } = await runParticipant(home, token, mission, ['status', id], 'north')
    assert.deepInclude(JSON.parse(stdout), { id, state: 'pending' })
    await assert.rejects(
      () => runParticipant(home, token, mission, ['--agent', 'south', 'status', id]),
      /404 unknown_push/
    )
  })

  test('{command} reads the paused mission without a VM')
    .with([
      { command: 'active', args: [] },
      { command: 'changes', args: [] },
      { command: 'search', args: ['search archives'] },
      { command: 'decide', args: [] },
    ] as const)
    .run(async ({ assert, cleanup, beyond: f }, { command, args }) => {
      const origin = participantOrigin()
      const home = mkdtempSync(join(realpathSync(tmpdir()), 'participant-commands-'))
      cleanup(() => rmSync(home, { recursive: true, force: true }))
      const enabled = participant.enabled
      cleanup(() => {
        participant.enabled = enabled
      })
      participant.enabled = true
      const { token } = await f.user()
      const identity = await f.request('/api/v1/tokens/current', token)
      identity.assertStatus(200)
      const info = await f.request(api, token)
      info.assertStatus(200)
      info.assertBodyContains({ cliRelease: participant.release })
      // Reproduce a completed registration without provisioning a real mission disk.
      const root = join(home, '.local/state/openswarm')
      const workspace = registration(root, origin, identity.body().owner, info.body())
      if (command === 'decide') {
        await assert.rejects(
          () => runParticipant(home, token, mission, ['decide']),
          /mission_updated/
        )
        workspace.readInstructions(identity.body().agent)
      }
      const found =
        command === 'search'
          ? await f.submit(token, { summary: 'Search the archives.' })
          : undefined
      const { id } = await f.start(token)
      participant.enabled = false
      const paused = await f.request(api, token)
      assert.notProperty(paused.body(), 'cliRelease')
      paused.assertBodyContains({ guest: { workspace: false, exec: false, run: false } })

      const { stdout } = await runParticipant(home, token, mission, [command, ...args])
      const expected = {
        active: { items: [{ id, base: null }] },
        changes: { events: [{ type: 'started', entity: id }] },
        search: { items: [{ oid: found, summary: 'Search the archives.' }] },
        decide: { active: [{ id }], policy: 'research' },
      }
      const result = JSON.parse(stdout)
      assert.containSubset(result, {
        schemaVersion: 1,
        workspaceId: workspace.record.id,
        ...expected[command],
      })
      if (command === 'decide') {
        assert.equal(result.suggestion, 'explore')
        assert.equal(result.decision.probability, 1)
        assert.isNumber(result.decision.draw)
        assert.isFalse('sample' in result.decision)
        assert.include(result.guidance, 'Explore a new direction')
      }
      assert.isFalse(existsSync(workspace.vm))
      assert.isFalse(existsSync(join(home, '.openswarm')))
    })
})
