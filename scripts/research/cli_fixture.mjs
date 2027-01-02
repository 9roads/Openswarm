// Reviewed fixture data on a disposable, loopback-only pilot. The SDK test double
// is attached to these child processes only and is never part of a CLI release.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { scheduler } from 'node:timers/promises'

const helpers = resolve(import.meta.dirname, '../../cli')

// Synchronous Git and Compose commands can block Node past the server's
// keep-alive timeout. Close each fixture connection instead of replaying a
// write whose outcome may already be durable.
export function fixtureFetch(url, options = {}) {
  const headers = new Headers(options.headers)
  headers.set('connection', 'close')
  return fetch(url, { ...options, headers })
}

// A write can cost five authenticated requests including permission checks
// after boot. Leave room for a group of up to 150 of the 1800 local requests/minute.
// Wait only for active windows in this disposable database. Do not reset the
// counters or retry a command that might already have changed the workspace.
export async function waitForAccountBudget(sql) {
  const remaining = Number(
    sql(`select greatest(0, max(expire) - floor(extract(epoch from clock_timestamp()) * 1000))
         from rate_limits where key like '%account:%' and points > 1650`)
  )
  assert.ok(Number.isInteger(remaining) && remaining >= 0 && remaining <= 60000)
  if (remaining > 0) await scheduler.wait(remaining)
}

export class Participants {
  constructor(origin, prefix) {
    assert.match(process.env.COMPOSE_PROJECT_NAME ?? '', /^openswarm-check-[a-z0-9-]+$/)
    assert.match(origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/)
    assert.ok(
      process.argv.length === 3 && ['--fixture', '--vm'].includes(process.argv[2]),
      'Choose --fixture for reviewed CI data or --vm on a native virtualization host.'
    )
    this.origin = origin
    this.native = process.argv[2] === '--vm'
    // macOS uses short Unix socket names and may have a very long TMPDIR.
    this.home = mkdtempSync(join(realpathSync('/tmp'), this.native ? 'os-' : prefix))
    this.binary = join(this.home, 'bin', 'openswarm')
    this.env = {
      HOME: this.home,
      PATH: join(this.home, 'bin') + ':' + process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      SWARM_API: origin,
    }
  }

  install() {
    execFileSync('sh', ['scripts/install-cli.sh'], { env: { ...this.env, PREFIX: this.home } })
    assert.ok(existsSync(this.binary))
    this.contract = join(this.home, 'bin', 'contract')
    execFileSync('sh', ['cli/go.sh', 'test', '-c', '-o', this.contract, '.'])
    console.log(this.native ? 'Using native mission VMs.' : 'Using the trusted CI SDK fixture.')
  }

  // Keep the entire check to a single live VM, even across separate accounts.
  select(actor) {
    if (this.current === actor) return
    this.stop()
    this.current = actor
    if (actor.joined) actor.cli('vm', 'start')
  }

  stop() {
    if (!this.current) return
    const actor = this.current
    // The local stop receipt verifies shutdown even if the API is unavailable.
    const { status } = actor.cli('vm', 'stop')
    assert.equal(status, 'stopped')
    this.current = undefined
  }

  close() {
    // Never unlink a native VM disk while the runtime may still own it.
    try {
      this.stop()
    } catch (error) {
      if (this.native) {
        console.error('Retained temporary HOME pending VM shutdown verification:', this.home)
      } else {
        rmSync(this.home, { recursive: true, force: true })
      }
      if (this.current?.joined) throw error
      // A failed join may have left no VM registration. Keep the join error.
      return
    }
    rmSync(this.home, { recursive: true, force: true })
  }
}

export class Participant {
  constructor(check, name, token, mission) {
    assert.match(name, /^[a-z]+$/)
    assert.ok(token.startsWith('oat_'), 'Expected an isolated development token')
    this.check = check
    this.name = name
    this.mission = mission
    this.token = token
    this.home = join(check.home, name)
    mkdirSync(this.home, { recursive: true, mode: 0o700 })
    this.env = { ...check.env, HOME: this.home, SWARM_TOKEN: token }
  }

  command(args, { input, point } = {}) {
    const { native, binary } = this.check
    const production = native && !point
    const prefix = production ? [] : ['--contract', native ? 'native' : 'fixture', helpers]
    const result = spawnSync(production ? binary : this.check.contract, [...prefix, ...args], {
      cwd: this.home,
      env: { ...this.env, POINT: point },
      input,
      encoding: 'utf8',
      timeout: native ? 600000 : 150000,
      maxBuffer: 8 * 1024 * 1024,
    })
    if (result.error) throw result.error
    return result
  }

  invoke(args, options) {
    const result = this.command(args, options)
    if (result.status !== 0) {
      const error = result.stderr.replace(/https?:\/\/\S+/g, '[url]').slice(-1200)
      throw new Error(this.name + ' ' + args[0] + ' failed. ' + error)
    }
    return result.stdout
  }

  join({ interrupt = false } = {}) {
    if (this.check.native) {
      this.check.stop()
      this.invoke(['setup', '--json'])
    }
    this.check.select(this)
    if (interrupt) {
      this.interrupt('joining', ['join', this.mission])
      assert.throws(() => this.cli('mission', 'readme'), /Finish openswarm join/)
    }
    const info = JSON.parse(this.invoke(['join', this.mission, '--json']))
    this.joined = true
    assert.equal(this.cli('mission', 'readme').instructions, info.instructions)
    return info
  }

  cli(...args) {
    if (['start', 'resume', 'fetch', 'mission'].includes(args[0])) this.check.select(this)
    return JSON.parse(this.invoke(['--mission', this.mission, ...args, '--json']))
  }

  decide() {
    const board = this.cli('decide')
    assert.ok(Array.isArray(board.items) && Array.isArray(board.active))
    assert.ok(board.suggestion && board.key)
    return board
  }

  at(attempt, ...args) {
    if (!['heartbeat', 'progress', 'handoff', 'status', 'release'].includes(args[0]))
      this.check.select(this)
    return this.cli('--attempt', attempt.id, ...args)
  }

  source(oid, ...args) {
    this.check.select(this)
    return this.cli('--source', oid, ...args)
  }

  read(attempt, path) {
    return this.at(attempt, 'read', path)
  }

  write(attempt, path, input, expect) {
    this.check.select(this)
    const args = ['--mission', this.mission, '--attempt', attempt.id, 'write', path, '--parents']
    if (expect === true) args.push('--replace')
    else if (expect) args.push('--expect', expect)
    return JSON.parse(this.invoke([...args, '--json'], { input }))
  }

  record(attempt, path, value) {
    this.read(attempt, path)
    this.write(attempt, path, JSON.stringify(value) + '\n', true)
  }

  exec(attempt, argv, input) {
    this.check.select(this)
    return this.invoke(
      ['--mission', this.mission, '--attempt', attempt.id, 'exec', '--', ...argv],
      { input }
    )
  }

  git(attempt, ...args) {
    return this.exec(attempt, ['git', ...args]).trim()
  }

  interrupt(point, args) {
    this.check.select(this)
    const marker = join(this.home, point)
    rmSync(marker, { force: true })
    const child = this.command(['--mission', this.mission, ...args, '--json'], { point })
    assert.equal(child.signal, 'SIGKILL', 'Did not reach ' + point + ' ' + child.stderr.slice(-500))
    assert.ok(existsSync(marker), 'Missing interruption marker ' + point)
  }
}
