#!/usr/bin/env node
import { join } from 'node:path'
import Arguments, { guide } from './arguments.js'
import type { Invocation } from '../types/cli.js'
import { Client, RequestError } from './client.js'
import Editor from './editor.js'
import { GuestRejected, GuestTerminal, OutcomeUnknown } from './guest.js'
import Participant from './participant.js'
import ResearchRuntime from './runtime.js'
import MissionVm from './sandbox.js'
import Workspace, { State, LockBusy, type MissionWorkspace, slug, stateHome } from './workspace.js'
import type { MissionInfo } from '../types/protocol.js'

class OpenSwarm {
  async #main(input: Invocation) {
    const { command, args, flags } = input
    const api = new Client()
    switch (command) {
      case 'help':
        return guide
      case 'version':
        return { version: guide.version }
      case 'editor':
        return new Editor(api).research(args)
      case 'doctor':
        return new ResearchRuntime().doctor()
      case 'setup':
        return MissionVm.setup()
      case 'agents':
        return api.agents()
      case 'vm stop':
        return MissionVm.stopLocal(Client.origin, flags)
      case 'login':
      case 'logout': {
        const unlock = await Workspace.reserve(
          join(State.privateDirectory(stateHome), 'credentials')
        )
        try {
          if (command === 'logout') return await api.logout()
          return await api.login(Boolean(flags.json), flags.agent)
        } finally {
          unlock()
        }
      }
    }

    if (
      (command === 'join' || command === 'default') &&
      args[0] &&
      flags.mission &&
      flags.mission !== args[0]
    )
      throw new Error('Conflicting mission selectors')
    if (command === 'join' && !slug.test(args[0])) throw new Error('Invalid mission slug')
    const identity = flags.agent
      ? await api.select(flags.agent, command === 'join')
      : await api.identity()
    const registry = new Workspace(Client.origin, identity, stateHome, flags.agent)
    if (command === 'workspace') return { ...registry.list(), profile: flags.agent }
    let project: MissionWorkspace
    let info: MissionInfo | undefined
    if (command === 'join') {
      const name = args[0]
      info = await api.request<MissionInfo>('/missions/' + name)
      if (info.slug !== name || info.guest?.workspace !== true)
        throw new Error('Mission workspace unavailable. Check participation and pause status.')
      const unlock = await Workspace.reserve(join(stateHome, 'register-' + registry.id(name)))
      try {
        project = registry.register(info)
      } finally {
        unlock()
      }
    } else {
      const resume = command === 'resume'
      project = registry.resolve(
        command === 'default' ? (args[0] ?? flags.mission) : flags.mission,
        resume ? args[0] : flags.attempt,
        resume
      )
    }
    const workspaceId = project.record.id
    if (command === 'vm status') return { workspaceId, ...(await new MissionVm(project).status()) }
    if (command === 'vm config')
      return { workspaceId, ...(await new MissionVm(project).configure(flags)) }
    if (!project.joined && !['join', 'vm start'].includes(command))
      throw new Error('Finish openswarm join ' + project.record.slug + ' first.')
    if (command === 'default') {
      if (!args[0] && !flags.mission) throw new Error('Specify a default mission slug')
      registry.setDefault(project.record)
      return { workspaceId, default: project.record.slug }
    }
    info ??= await api.request<MissionInfo>('/missions/' + project.record.slug)
    project.check(info)
    const participant = new Participant(api, project, info, input)
    const result = await participant.dispatch()
    if (command === 'run' || command === 'exec') {
      if (typeof result !== 'number') throw new Error('Missing guest exit status')
      process.exitCode = result
      return
    }
    return {
      ...(result as object),
      workspaceId,
      attemptId: participant.attemptId,
      ...(command === 'join' &&
        flags.agent && { profile: flags.agent, owner: identity.owner, agent: identity.agent }),
    }
  }

  #display({ command, flags }: Invocation, result: unknown) {
    if (result === undefined) return
    if (!flags.json) {
      if (command === 'help')
        return process.stdout.write(
          [guide.usage, '', ...guide.commands, '', ...guide.notes, ''].join('\n')
        )
      if (command === 'version') return process.stdout.write(guide.version + '\n')
      if (command === 'read' || command === 'mission readme' || command === 'diff') {
        const { text, truncated } = result as {
          text: string
          truncated?: boolean
        }
        if (truncated)
          process.stderr.write('Output truncated. Use --lines N-M to select a smaller range.\n')
        return process.stdout.write(process.stdout.isTTY ? GuestTerminal.display(text) : text)
      }
    }
    const text = JSON.stringify(
      { ...(result as object), schemaVersion: 1 },
      null,
      flags.json ? 0 : 2
    )
    process.stdout.write((process.stdout.isTTY ? GuestTerminal.display(text) : text) + '\n')
  }

  #failure(error: unknown, json: boolean, command?: string) {
    let code = 'openswarm_error'
    let next = 'Check openswarm --help and openswarm workspace --json.'
    if (error instanceof RequestError) {
      code = error.code
      next =
        error.status === 401
          ? 'Sign in again with openswarm login.'
          : 'Check the mission, lease or receipt with openswarm status.'
      if (error.status === 403 && command === 'login')
        next =
          'Retry login or revoke an existing grant with openswarm logout on the same SWARM_API.'
      if (error.code === 'rate_limited')
        next = 'Wait for the rate limit to reset. Check any pending work before retrying.'
      if (error.code === 'artifact_quota')
        next = 'Check storage quota and reduce new uploads before retrying.'
      if (error.code === 'agent_limit')
        next =
          'With the same SWARM_API, run openswarm agents and reuse an existing name on this login.'
      if (error.code === 'active_limit')
        next = 'Check openswarm active and finish or release an investigation first.'
      if (error.code === 'pending_limit')
        next = 'Wait for earlier submissions to leave the screening queue.'
    } else if (error instanceof OutcomeUnknown) {
      code = error.code
      next =
        'Inspect openswarm status and the affected files before recovery. Do not retry automatically.'
    } else if (error instanceof GuestRejected) code = error.code
    else if (error instanceof LockBusy) code = 'busy'
    const message = (error instanceof Error ? error.message : 'Command failed')
      .slice(0, 2500)
      .replace(/[^ -~]/g, ' ')
      .replace(/https?:\/\/\S+/gi, '[url]')
      .replace(/oat_\S+/g, '[credential]')
    process.stderr.write(
      (json
        ? JSON.stringify({ schemaVersion: 1, code, error: message, next })
        : code + ' ' + message) + '\n'
    )
    process.exitCode = error instanceof OutcomeUnknown ? error.exitCode : 1
  }

  async run(argv: string[]) {
    let input: Invocation | undefined
    try {
      input = Arguments.parse(argv)
      this.#display(input, await this.#main(input))
    } catch (error) {
      this.#failure(
        error,
        input ? Boolean(input.flags.json) : argv.includes('--json'),
        input?.command
      )
    }
  }
}

await new OpenSwarm().run(process.argv.slice(2))
