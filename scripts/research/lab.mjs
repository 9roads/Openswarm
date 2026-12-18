#!/usr/bin/env node
// Run from a joined Pack repository or one of its native attempt worktrees.
import { spawnSync } from 'node:child_process'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  unlinkSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Git, read, save } from '../../build/cli/git.js'
import { digest, secretPattern } from '../../build/lib/protocol.js'
import { oid, publication } from './record.mjs'
import { journal } from './trace.mjs'

const cli = resolve(import.meta.dirname, '../../build/cli/git_swarm.js')
const { PACK_RUN_ID: run, LAB_READER: reader } = process.env
const git = new Git()
const codecLimit = 16384

function sourceBytes(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || !stat.size || stat.size > codecLimit)
      throw new Error('Expected a 1–16384 byte codec')
    const bytes = readFileSync(fd)
    if (stat.size !== bytes.length || secretPattern.test(bytes.toString())) {
      throw new Error('Codec changed or may contain credentials')
    }
    return bytes
  } finally {
    closeSync(fd)
  }
}

function evaluator(state, bytes, target) {
  const file = process.env.PACK_EVALUATOR
  if (!file || !isAbsolute(file))
    throw new Error('Set PACK_EVALUATOR to a trusted absolute executable')
  const args = [state.id, state.base]
  if (target) args.push(target)
  const { PATH, HOME, DOCKER_HOST, DOCKER_CONTEXT, PACK_SIGNING_FILE, PACK_DATA_FILE } = process.env
  const result = spawnSync(file, args, {
    cwd: tmpdir(),
    input: bytes,
    timeout: 100000,
    maxBuffer: 16384,
    encoding: 'utf8',
    env: {
      PATH,
      HOME,
      DOCKER_HOST,
      DOCKER_CONTEXT,
      PACK_RUN_ID: run,
      PACK_SIGNING_FILE,
      PACK_DATA_FILE,
    },
  })
  if (result.status !== 0)
    throw new Error('Isolated evaluation failed. Record the observed failure with lab failure')
  const trial = JSON.parse(result.stdout)
  const { input, receipt } = trial
  if (
    input.source !== digest(bytes) ||
    input.code !== bytes.length ||
    receipt.attempt !== state.id ||
    receipt.base !== state.base ||
    receipt.target !== (target ?? null) ||
    receipt.run !== run
  ) {
    throw new Error('Receipt does not match this trial')
  }
  return trial
}

function main([command, ...args]) {
  if (!command || command === 'help') return { guide: join(import.meta.dirname, 'README.md') }
  if (git.connection().slug !== 'pack') throw new Error('Run inside a joined Pack repository')
  const trace = journal(git.common, run, reader)
  const swarm = (verb, ...params) => {
    const result = spawnSync(process.execPath, [cli, verb, ...params, '--json'], {
      encoding: 'utf8',
      timeout: 240000,
      maxBuffer: 65536,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    if (result.status !== 0) throw new Error('git swarm ' + verb + ' failed')
    const data = JSON.parse(result.stdout)
    trace(verb, data)
    return data
  }
  const [arg, other] = args
  switch (command) {
    case 'feed':
      return swarm('explore', ...args)
    case 'decide':
    case 'search':
    case 'active':
    case 'inspect':
    case 'progress':
    case 'resume':
    case 'status':
    case 'heartbeat':
    case 'release':
      return swarm(command, ...args)
    case 'changes':
      return swarm('changes', ...args, '--reader', reader)
    case 'start':
      return swarm('start', ...args, '--scope', 'sensors')
    case 'fetch': {
      if (!other) throw new Error('Specify an unused destination outside the worktree')
      const detail = swarm('inspect', oid(arg))
      if (!detail.artifact || !detail.evidence?.source) throw new Error('No recorded codec')
      const result = swarm('artifact', 'get', detail.artifact, '--output', other)
      if (result.sha256 !== detail.evidence.source)
        throw new Error('Artifact does not match receipt')
      trace('fetch', { oid: arg, sha256: result.sha256 })
      return result
    }
  }

  const draft = command === 'run' ? { source: arg } : publication(command, args)
  if (secretPattern.test(JSON.stringify(draft.record ?? {}))) throw new Error('Potential secret')
  if (resolve(process.cwd()) !== git.root)
    throw new Error('Run from the root of your attempt worktree')
  const state = read(git.path)
  if (state.outcome !== 'active' || state.pending || git.head !== state.base) {
    throw new Error('Use an active, unpublished draft. Check git swarm status before retrying')
  }
  swarm('heartbeat')
  // Re-read live work immediately before expensive operations. Avoid advancing
  // the reader's changes cursor, which belongs to the worker.
  const active = swarm('active')
  const base = swarm('inspect', state.base)
  process.stderr.write(
    JSON.stringify({
      active,
      disputed: base.disputed,
      needsReview: base.needsReview,
      notices: base.backlinks.filter((edge) => ['corrects', 'refutes'].includes(edge.relation)),
    }) + '\n'
  )
  const { record, complete, verify, source } = draft
  let trial
  if (source) {
    const bytes = sourceBytes(source)
    const rerun =
      verify ??
      (record?.kind === 'dispute'
        ? record.links.find((l) => l.relation === 'refutes').target
        : undefined)
    const target = rerun ? swarm('inspect', rerun) : null
    if (target) {
      if (
        !['result', 'correction'].includes(target.kind) ||
        target.evidence?.source !== digest(bytes)
      ) {
        throw new Error('Review the exact published source before verification')
      }
    }
    trace('trial-start', { id: state.id, base: state.base, oid: verify, sha256: digest(bytes) })
    try {
      trial = evaluator(state, bytes, rerun)
    } catch (error) {
      trace('trial-error', { id: state.id })
      throw error
    }
    const { input, receipt, exact, score } = trial
    const measurement = {
      id: state.id,
      nonce: receipt.nonce,
      sha256: input.source,
      measured: score,
      verdict: exact ? 'passed' : 'failed',
    }
    trace('trial-finish', measurement)
    if (command === 'run') return measurement
    if (
      verify &&
      (!exact || input.packet !== target.evidence.packet || score !== target.measured)
    ) {
      throw new Error(
        'Reproduction differs. Use lab dispute with --source to attach the new measurement'
      )
    }
    if (!exact && !['dispute', 'failure'].includes(record.kind)) {
      throw new Error('Round trip failed. Report it with lab failure or lab dispute')
    }
    swarm('heartbeat')
  } else if (command === 'run') throw new Error('Expected codec path')

  // Only replace an unchanged pointer or receipt produced by an earlier push.
  for (const name of ['receipt.json', 'evidence.json']) {
    const path = join(git.root, name)
    if (!existsSync(path)) continue
    git.run(['diff', '--quiet', 'HEAD', '--', name])
    git.run(['ls-files', '--error-unmatch', '--', name])
    unlinkSync(path)
  }
  const files = ['swarm.json', 'trial.json']
  if (trial) {
    const pointer = swarm('artifact', 'add', source)
    if (pointer.sha256 !== trial.input.source) throw new Error('Source changed after evaluation')
    save(join(git.root, 'receipt.json'), trial.receipt)
    files.push('receipt.json', 'evidence.json')
  }
  save(join(git.root, 'trial.json'), trial?.input ?? {})
  save(join(git.root, 'swarm.json'), record)
  git.run(['rm', '--cached', '--ignore-unmatch', '--', 'receipt.json', 'evidence.json'])
  git.run(['add', '--', ...files])
  git.run(['commit', '-qm', 'Pack ' + record.kind])
  trace('commit', { id: state.id, base: state.base, oid: git.head, links: record.links })
  return swarm('push', ...(complete ? ['--complete'] : []))
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2))))
} catch (error) {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
}
