import { once, type EventEmitter } from 'node:events'
import type { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import type { Sandbox, ExecHandle } from 'microsandbox'
import type { Guest, GuestOptions } from '../types/guest.js'
import type { VmLimits } from '../types/cli.js'
import { oidPattern } from '../lib/protocol.js'
import { uuid } from './workspace.js'

export class GuestRejected extends Error {
  readonly code = 'guest_rejected'
}

export class OutcomeUnknown extends Error {
  readonly code = 'outcome_unknown'
  constructor(
    message = 'The guest connection ended after dispatch. Check openswarm status and inspect the draft before retrying.',
    readonly exitCode: 1 | 124 | 130 = 1
  ) {
    super(message)
  }
}

// The guest receives an argument vector, never a command assembled by a host shell.
// /usr/bin/env clears even the base image's variables. All tools run as swarm.
export default class VmGuest implements Guest {
  readonly repo = '/work/repo'
  readonly root: string
  readonly home: string
  readonly runtime: NonNullable<Guest['runtime']>

  constructor(
    private vm: Sandbox,
    private limits: VmLimits,
    image: string,
    private expires: number,
    private beforeDispatch: () => Promise<() => void>,
    readonly checkDisk: (bytes: number) => void,
    attempt?: string,
    source?: string
  ) {
    if (
      (attempt && !uuid.test(attempt)) ||
      (source && !oidPattern.test(source)) ||
      (source && attempt)
    )
      throw new Error('Invalid guest workspace selection')
    this.root = attempt
      ? '/work/attempts/' + attempt
      : source
        ? '/work/fetches/' + source
        : this.repo
    this.home = '/work/homes/' + (attempt ?? 'mission')
    const { cpus, memoryMiB, diskGiB } = limits
    this.runtime = { image, cpus, memoryMiB, diskGiB }
  }

  get timeoutMs() {
    const remaining = this.expires - Date.now()
    if (remaining < 1500)
      throw new Error(
        'VM lifetime exhausted. Inspect the previous outcome and run openswarm vm start.'
      )
    // Reserve cleanup time outside the user's command budget, while keeping
    // the entire SDK operation inside the remaining VM lifetime.
    return Math.min(this.limits.commandSeconds * 1000 + 3500, Math.floor(remaining - 500))
  }

  async stream(argv: string[], options: GuestOptions = {}): Promise<ExecHandle> {
    const { cwd = this.root, env = {}, input, pipe } = options
    if (
      !argv[0] ||
      argv.some((arg) => typeof arg !== 'string' || arg.includes('\0')) ||
      Buffer.byteLength(JSON.stringify(argv)) > 96 * 1024 ||
      (input !== undefined && pipe)
    )
      throw new Error('Invalid guest arguments or input')
    const variables = {
      PATH: '/opt/openswarm/bin:/usr/local/bin:/usr/bin:/bin',
      HOME: this.home,
      LANG: 'C.UTF-8',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_ALLOW_PROTOCOL: '',
      ...env,
    }
    const args = ['-i', '--', ...Object.entries(variables).map(([k, v]) => k + '=' + v), ...argv]
    const unlock = await this.beforeDispatch()
    try {
      if (this.vm.contextKind !== 'local' || (await this.vm.status()) !== 'running')
        throw new GuestRejected('The VM stopped before dispatch. Check openswarm vm status.')
      const timeout = Math.min(options.timeoutMs ?? 60000, this.timeoutMs)
      if (!Number.isSafeInteger(timeout) || timeout < 1) throw new Error('Invalid command timeout')
      try {
        const handle = await this.vm.execStreamWith('/usr/bin/env', (builder) => {
          const exec = builder.args(args).user('1000:1000').cwd(cwd).timeoutMilliseconds(timeout)
          if (pipe) return exec.stdinPipe()
          if (input !== undefined) return exec.stdinBytes(Buffer.from(input))
          return exec.stdinNull()
        })
        if (this.vm.ownsLifecycle) await this.vm.detach()
        return handle
      } catch {
        throw new OutcomeUnknown()
      }
    } finally {
      unlock()
    }
  }

  async run(argv: string[], options: GuestOptions = {}) {
    const max = options.max ?? 4 * 1024 * 1024
    const input = options.input
    const large = input !== undefined && Buffer.byteLength(input) > 65536
    const job = await this.stream(
      argv,
      large ? { ...options, input: undefined, pipe: true } : options
    )
    const out: Buffer[] = []
    let size = 0
    let diagnostic = ''
    let exited = false
    const send = async () => {
      if (!large) return
      const sink = await job.takeStdin()
      if (!sink) throw new OutcomeUnknown()
      const bytes = Buffer.from(input)
      try {
        for (let i = 0; i < bytes.length; i += 65536) await sink.write(bytes.subarray(i, i + 65536))
      } finally {
        await sink.close()
      }
    }
    const sending = send().catch(() => false)
    try {
      for await (const event of job) {
        if (event.kind === 'stderr' && diagnostic.length < 2048)
          diagnostic += Buffer.from(event.data).toString('utf8', 0, 2048)
        if (event.kind === 'stdout') {
          size += event.data.byteLength
          if (size > max)
            throw new OutcomeUnknown(
              'Guest output exceeded the limit. Check status and the affected files before retrying.'
            )
          out.push(Buffer.from(event.data))
        }
        if (event.kind === 'exited') {
          exited = true
          if (event.code !== 0)
            throw new GuestRejected(
              diagnostic
                .slice(0, 2048)
                .replace(/[^ -~]/g, ' ')
                .trim() || 'Guest tool exited with code ' + event.code
            )
        }
      }
      if (!exited || (await sending) === false) throw new OutcomeUnknown()
      return Buffer.concat(out)
    } catch (error) {
      if (error instanceof GuestRejected || error instanceof OutcomeUnknown) throw error
      throw new OutcomeUnknown()
    } finally {
      if (!exited) await job.kill().catch(() => undefined)
    }
  }

  // GNU timeout signals the guest process group. Its shorter budget gives the
  // group a chance to exit before the SDK enforces the outer deadline.
  async execute(argv: string[], requested = this.limits.commandSeconds) {
    if (!argv[0] || argv[0].startsWith('-'))
      throw new GuestRejected('Expected a guest program after exec --')
    if (!Number.isInteger(requested) || requested < 1 || requested > this.limits.commandSeconds)
      throw new GuestRejected('Invalid timeout')
    const timeoutMs = Math.min(requested * 1000 + 3500, this.timeoutMs)
    if (timeoutMs < 4500)
      throw new GuestRejected(
        'Too little VM lifetime remains. Stop and start the VM before running.'
      )
    const seconds = Math.floor((timeoutMs - 3500) / 1000)
    const job = await this.stream(['/usr/bin/timeout', '-k', '2s', '--', seconds + 's', ...argv], {
      pipe: true,
      timeoutMs,
    })
    return new GuestTerminal().forward(job, seconds, timeoutMs)
  }
}

// The SDK deadline only bounds guest work. A host reader may stop consuming
// output while leaving the pipe open. Bound that wait independently.
export class GuestTerminal {
  constructor(
    private stdin: Readable = process.stdin,
    private stdout: Writable = process.stdout,
    private stderr: Writable = process.stderr,
    private events: EventEmitter = process
  ) {}

  // Escape terminal commands from peer files or guest programs. Keep pipes
  // byte-for-byte intact, including binary data and non-UTF-8 output.
  static display(text: string) {
    return text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, (char) =>
      char === '\t' || char === '\n'
        ? char
        : '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0')
    )
  }

  async #send(job: ExecHandle, signal: AbortSignal) {
    const sink = await job.takeStdin()
    if (!sink) throw new OutcomeUnknown()
    try {
      for await (const chunk of this.stdin) {
        if (signal.aborted) break
        await sink.write(chunk)
      }
    } finally {
      await sink.close()
    }
  }

  async forward(job: ExecHandle, seconds: number, timeoutMs: number) {
    const started = performance.now()
    const control = new AbortController()
    const { signal } = control
    const done = Promise.withResolvers<124 | 130>()
    let exited = false
    let cancelled = false
    let grace: NodeJS.Timeout | undefined
    let blocked: Writable | undefined
    const interrupt = () => {
      if (cancelled) return
      cancelled = true
      void job.signal(2).catch(() => undefined)
      // Let the guest's process group handle SIGINT and close its pipes.
      grace = setTimeout(() => done.resolve(130), 2500)
      control.abort()
    }
    const fault = () =>
      done.reject(
        new OutcomeUnknown(
          'The output stream closed. Inspect the worktree and status before retrying.'
        )
      )
    const deadline = setTimeout(() => done.resolve(cancelled ? 130 : 124), timeoutMs)
    this.events.once('SIGINT', interrupt)
    this.events.once('SIGTERM', interrupt)
    this.stdout.on('error', fault)
    this.stderr.on('error', fault)
    const receive = async () => {
      const decoders = new Map<Writable, StringDecoder>()
      for (const stream of [this.stdout, this.stderr]) {
        if ('isTTY' in stream && stream.isTTY) decoders.set(stream, new StringDecoder('utf8'))
      }
      for await (const event of job) {
        if (event.kind === 'exited') {
          exited = true
          if (cancelled) return 130
          for (const [stream, decoder] of decoders) {
            const tail = decoder.end()
            if (tail) stream.write(GuestTerminal.display(tail))
          }
          if (event.code === 137 && performance.now() - started >= seconds * 1000) return 124
          return event.code
        }
        if (signal.aborted || (event.kind !== 'stdout' && event.kind !== 'stderr')) continue
        const stream = event.kind === 'stdout' ? this.stdout : this.stderr
        const decoder = decoders.get(stream)
        const data = decoder ? GuestTerminal.display(decoder.write(event.data)) : event.data
        if (!stream.write(data)) {
          blocked = stream
          try {
            await once(stream, 'drain', { signal })
          } catch (error) {
            if (!signal.aborted) throw error
            stream.destroy()
          } finally {
            blocked = undefined
          }
        }
      }
      throw new OutcomeUnknown()
    }
    // A program can exit without reading all its input. Its exit status wins
    // over a closed guest stdin, as it would for a regular pipeline.
    void this.#send(job, signal).catch(() => undefined)
    const receiving = receive()
    let result: number
    try {
      result = await Promise.race([receiving, done.promise])
    } catch (error) {
      if (cancelled) result = 130
      else if (error instanceof Error && error.name === 'ExecTimeoutError') result = 124
      else throw error instanceof OutcomeUnknown ? error : new OutcomeUnknown()
    } finally {
      clearTimeout(deadline)
      clearTimeout(grace)
      this.events.removeListener('SIGINT', interrupt)
      this.events.removeListener('SIGTERM', interrupt)
      this.stdout.removeListener('error', fault)
      this.stderr.removeListener('error', fault)
      control.abort()
      blocked?.destroy()
      this.stdin.destroy()
      if (!exited) {
        // A signal or a completed kill RPC alone cannot confirm process exit.
        // Keep consuming the stream until the terminal event or the grace bound.
        const bound = Promise.withResolvers<void>()
        const timer = setTimeout(() => bound.resolve(), 1500)
        try {
          const kill = job.kill().catch(() => undefined)
          await Promise.race([Promise.all([kill, receiving.catch(() => undefined)]), bound.promise])
        } finally {
          clearTimeout(timer)
        }
      }
    }
    if (!exited)
      throw new OutcomeUnknown(
        'Guest termination was not confirmed. Inspect openswarm status and stop the VM before recovery.',
        result === 130 ? 130 : 124
      )
    return result
  }
}
