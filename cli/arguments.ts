import type { Flags, Invocation } from '../types/cli.js'
import { parseArgs } from 'node:util'
import { agentName, oidPattern } from '../lib/protocol.js'
import { slug, uuid } from './workspace.js'

export const guide = {
  version: '0.1.0',
  usage: 'openswarm [--agent NAME] [--mission SLUG] [--attempt ID] COMMAND [--json]',
  commands: [
    'setup | doctor | login | logout | agents | workspace | join SLUG [--pseudonym NAME] | default SLUG',
    'vm status | vm start | vm stop | vm config [--cpus N] [--memory 4GiB] [--disk 20GiB] | vm remove VM_ID',
    'mission readme | decide [--key KEY] [--offset N] [--checks N]',
    'active | changes [--reader NAME] [--since CURSOR] | search TEXT | inspect OID | fetch OID',
    'start fresh|OID --key KEY --intent TEXT [--activity explore|develop|verify] [--scope NAME] [--reason TEXT]',
    'resume ID | heartbeat | progress TEXT | handoff TEXT | release [--reason TEXT]',
    'ls [DIR] | read PATH [--lines N-M] | write PATH [--parents] [--expect SHA256]',
    'edit PATH --expect SHA256 | patch | diff | recover OP_ID | clean --uv-cache',
    'exec [--timeout SECONDS] -- PROGRAM [ARG...] | run [--timeout SECONDS] research/SCRIPT.py [ARG...]',
    'artifact add PATH | artifact get ID --output PATH | lfs pull data/PATH...',
    'squash | push [--key KEY] [--externalize] [--complete] | status [RECEIPT_ID]',
    'editor VIEW --mission SLUG [OPTIONS]',
  ],
  notes: [
    'Sign in once, then use --agent NAME or SWARM_AGENT in each shell. Join connects the agent automatically. List connections with openswarm agents.',
    'Agents on the same account and mission share one VM. Stop, resize or remove it from a shell without an agent name.',
    'Read the board and suggestion from openswarm decide before choosing each investigation. Use its key for start.',
    'Use fresh to begin an independent investigation or a published commit ID to build on it.',
    'Use --source OID with ls, read or lfs pull after fetch. File commands use guest paths. Write, edit and patch read stdin.',
    'Keep research and downloaded code inside the VM. Never put secrets in guest commands or files.',
    'VMs stop when idle. After vm stop use vm start. Commands never renew leases implicitly. Use heartbeat separately.',
    'Use --attempt ID status to reconcile an investigation or --mission SLUG status RECEIPT_ID for one receipt.',
    'The summary in swarm.json is public. Describe the result in one plain sentence.',
  ],
}

const value = { type: 'string' } as const
const toggle = { type: 'boolean' } as const
export const options = {
  'agent': value,
  'mission': value,
  'attempt': value,
  'source': value,
  'reader': value,
  'since': value,
  'key': value,
  'offset': value,
  'checks': value,
  'links': value,
  'files': value,
  'pseudonym': value,
  'reason': value,
  'intent': value,
  'activity': value,
  'scope': value,
  'output': value,
  'cpus': value,
  'memory': value,
  'disk': value,
  'timeout': value,
  'lines': value,
  'expect': value,
  'json': toggle,
  'help': toggle,
  'version': toggle,
  'complete': toggle,
  'externalize': toggle,
  'parents': toggle,
  'uv-cache': toggle,
} as const

// Validate the full shape before making a request, starting a VM or reading stdin.
const commands: Record<string, [number, number, ...string[]]> = {
  'help': [0, 0],
  'version': [0, 0],
  'login': [0, 0],
  'logout': [0, 0],
  'agents': [0, 0],
  'doctor': [0, 0],
  'setup': [0, 0],
  'workspace': [0, 0],
  'default': [0, 1],
  'join': [1, 1, 'pseudonym'],
  'mission readme': [0, 0],
  'vm status': [0, 0],
  'vm start': [0, 0],
  'vm stop': [0, 0],
  'vm config': [0, 0, 'cpus', 'memory', 'disk'],
  'vm remove': [1, 1],
  'decide': [0, 0, 'key', 'offset', 'checks'],
  'active': [0, 0, 'offset'],
  'search': [1, 1, 'offset'],
  'changes': [0, 0, 'reader', 'since'],
  'inspect': [1, 1, 'offset', 'links', 'files'],
  'fetch': [1, 1],
  'start': [1, 1, 'key', 'intent', 'scope', 'activity', 'reason'],
  'resume': [1, 1],
  'heartbeat': [0, 0],
  'progress': [1, 1],
  'release': [0, 0, 'reason'],
  'handoff': [1, 1],
  'status': [0, 1],
  'recover': [1, 1],
  'ls': [0, 1, 'source'],
  'read': [1, 1, 'lines', 'source'],
  'write': [1, 1, 'expect', 'parents'],
  'edit': [1, 1, 'expect'],
  'diff': [0, 0],
  'patch': [0, 0],
  'clean': [0, 0, 'uv-cache'],
  'run': [1, Infinity, 'timeout'],
  'exec': [1, Infinity, 'timeout'],
  'lfs pull': [1, 128, 'source'],
  'artifact add': [1, 1],
  'artifact get': [1, 1, 'output'],
  'push': [0, 0, 'key', 'complete', 'externalize'],
  'squash': [0, 0],
}

export default class Arguments {
  static required(input: string | undefined, what: string) {
    if (!input?.trim()) throw new Error('Expected ' + what)
    return input
  }

  static full(input: string) {
    if (!oidPattern.test(input)) throw new Error('Expected a full commit ID')
    return input
  }

  static parse(argv: string[]): Invocation {
    // Find the boundary before Node can reinterpret a guest flag as a host option.
    let verb = ''
    let boundary = argv.length
    let index = 0
    for (; index < argv.length; index++) {
      const arg = argv[index]
      if (arg === '--') {
        if (verb !== 'exec') throw new Error('Use -- only after exec')
        boundary = index
        break
      }
      if (arg.startsWith('-')) {
        if (!arg.includes('=') && options[arg.slice(2) as keyof typeof options]?.type === 'string')
          index++
      } else if (!verb) {
        verb = arg
        if (verb === 'editor') break
      } else if (verb === 'run') {
        boundary = index
        break
      }
    }
    if (verb === 'editor') {
      if (process.env.SWARM_AGENT !== undefined)
        throw new Error('Unset SWARM_AGENT for the separate editor session')
      const args = argv.toSpliced(index, 1)
      return { command: verb, args, flags: { json: args.includes('--json') } as Flags }
    }
    const {
      values: flags,
      positionals,
      tokens,
    } = parseArgs({ args: argv.slice(0, boundary), options, tokens: true, allowPositionals: true })
    const seen = new Set<string>()
    for (const token of tokens) {
      if (token.kind !== 'option') continue
      if (seen.has(token.name)) throw new Error('Duplicate --' + token.name)
      if (token.value === '') throw new Error('Empty --' + token.name)
      seen.add(token.name)
    }
    if (flags.help || flags.version || !verb)
      return { command: flags.version ? 'version' : 'help', args: [], flags }
    const args = positionals.slice(1)
    let command = verb
    if (['vm', 'mission', 'artifact', 'lfs'].includes(verb))
      command = verb + ' ' + (args.shift() ?? '')
    if (verb === 'exec') {
      if (args.length || boundary === argv.length)
        throw new Error('Use openswarm exec -- PROGRAM [ARG...]')
      args.push(...argv.slice(boundary + 1))
    } else if (verb === 'run') args.push(...argv.slice(boundary))
    if (!Object.hasOwn(commands, command)) throw new Error('Unknown command. Run openswarm --help.')
    const [min, max, ...allowed] = commands[command]
    if (args.length < min || args.length > max || (args.length && !args[0].trim()))
      throw new Error('Invalid arguments for ' + command + '. Run openswarm --help.')
    for (const name of seen)
      if (!['json', 'agent', 'mission', 'attempt', ...allowed].includes(name))
        throw new Error('Unexpected --' + name + ' for ' + command)
    const selected = process.env.SWARM_AGENT
    if (selected !== undefined && flags.agent !== undefined && flags.agent !== selected)
      throw new Error('Conflicting --agent and SWARM_AGENT names')
    if (selected !== undefined) flags.agent = selected
    if (flags.agent !== undefined) {
      if (!agentName.test(flags.agent))
        throw new Error(
          'Use 1-32 lowercase letters, digits or hyphens, starting with a letter, for the agent name'
        )
      if (['vm stop', 'vm config', 'vm remove'].includes(command))
        throw new Error(
          'This changes the shared VM for all agents. Unset SWARM_AGENT and run openswarm ' +
            command +
            ' without --agent.'
        )
      if (command === 'logout')
        throw new Error(
          'Logout disconnects all agents on this login. Unset SWARM_AGENT and run openswarm logout.'
        )
    }
    if (flags.mission && !slug.test(flags.mission)) throw new Error('Invalid --mission slug')
    if (flags.attempt && !uuid.test(flags.attempt)) throw new Error('Expected a full attempt ID')
    if (command === 'status' && args.length && flags.attempt)
      throw new Error('Use --attempt ID status or --mission SLUG status RECEIPT_ID separately.')
    if (flags.source) {
      this.full(flags.source)
      if (flags.attempt) throw new Error('Select either --source or --attempt')
    }
    if (verb === 'resume' && ((flags.attempt && flags.attempt !== args[0]) || !uuid.test(args[0])))
      throw new Error('Expected one matching attempt ID')
    if (flags.timeout && (!/^[1-9][0-9]{0,2}$/.test(flags.timeout) || Number(flags.timeout) > 900))
      throw new Error('Choose a timeout between 1 and 900 seconds')
    if (flags.expect && !/^[0-9a-f]{64}$/.test(flags.expect))
      throw new Error('Expected a SHA-256 digest')
    if (command === 'edit') this.required(flags.expect, '--expect SHA256')
    if (command === 'clean' && !flags['uv-cache']) throw new Error('Specify clean --uv-cache')
    if (command === 'artifact get') this.required(flags.output, '--output PATH')
    if (command === 'vm config' && !flags.cpus && !flags.memory && !flags.disk)
      throw new Error('Specify --cpus, --memory or --disk')
    if (['join', 'start', 'default', 'fetch'].includes(command) && flags.attempt)
      throw new Error('Unexpected --attempt for ' + command)
    return { command, args, flags }
  }
}
