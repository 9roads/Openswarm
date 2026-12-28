#!/usr/bin/env node
// Host-side protocol and bookkeeping. Worktrees, codecs and execution stay in the VM.
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import { digest, secretPattern } from '../../build/lib/protocol.js'
import { oid, publication } from './record.mjs'
import { journal } from './trace.mjs'

const hash = /^[a-f0-9]{64}$/
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const {
  PACK_RUN_ID: run,
  LAB_READER: reader,
  PATH,
  HOME,
  SWARM_API,
  SWARM_AGENT,
  SWARM_TOKEN,
  DBUS_SESSION_BUS_ADDRESS,
} = process.env
const client = { PATH, HOME, SWARM_API, SWARM_AGENT, SWARM_TOKEN, DBUS_SESSION_BUS_ADDRESS }
const cli = join(HOME, '.local/bin/openswarm')

function journalDirectory(id) {
  let path = join(realpathSync(HOME), '.local/state/openswarm')
  for (const part of ['', 'pack', id]) {
    path = join(path, part)
    if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 })
    const stat = lstatSync(path)
    if (
      !stat.isDirectory() ||
      stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0 ||
      realpathSync(path) !== path
    )
      throw new Error('Expected a private OpenSwarm state directory')
  }
  return path
}

function invoke(args, input) {
  const result = spawnSync(cli, args, {
    input,
    env: client,
    encoding: 'utf8',
    timeout: 240000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
  })
  if (result.status !== 0)
    throw new Error('OpenSwarm command failed. Inspect the attempt before retrying.')
  return result.stdout
}

function scratch(path) {
  if (!path?.startsWith('scratch/')) throw new Error('Use a guest path under scratch/')
  return path
}

function sourceBytes(file) {
  const bytes = Buffer.from(file.text)
  if (file.truncated || !bytes.length || bytes.length > 16384)
    throw new Error('Expected a 1–16384 byte UTF-8 codec')
  if (digest(bytes) !== file.sha256 || secretPattern.test(file.text))
    throw new Error('Codec changed or may contain credentials')
  return bytes
}

function evaluator(state, bytes, target) {
  const file = process.env.PACK_EVALUATOR
  if (!file || !isAbsolute(file))
    throw new Error('Set PACK_EVALUATOR to a trusted absolute executable')
  const args = [state.id, state.base ?? 'fresh']
  if (target) args.push(target)
  const { PACK_SIGNING_FILE, PACK_DATA_FILE } = process.env
  // Only the built-in operator tool needs to dispatch to this participant VM.
  // Never send a participant credential to an external evaluator.
  const bundled = realpathSync(file) === realpathSync(join(import.meta.dirname, 'evaluator.mjs'))
  const result = spawnSync(file, args, {
    cwd: tmpdir(),
    input: bytes,
    timeout: 240000,
    maxBuffer: 16384,
    encoding: 'utf8',
    env: {
      ...(bundled ? client : { PATH, HOME }),
      PACK_RUN_ID: run,
      PACK_SIGNING_FILE,
      PACK_DATA_FILE,
    },
  })
  if (result.status !== 0)
    throw new Error('Evaluation failed. Record the observed failure with lab failure')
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

function main(argv) {
  let attempt
  if (argv[0] === '--attempt') {
    attempt = argv[1]
    if (!uuid.test(attempt)) throw new Error('Use --attempt ID before the lab command')
    argv = argv.slice(2)
  }
  const [command, ...args] = argv
  if (!command || command === 'help') return { guide: join(import.meta.dirname, 'README.md') }
  const workspace = JSON.parse(invoke(['workspace', '--json'])).workspaces.find(
    (entry) => entry.slug === 'pack'
  )
  if (!workspace?.joined || !hash.test(workspace.id))
    throw new Error('Run openswarm join pack first')
  const trace = journal(journalDirectory(workspace.id), run, reader)
  const mission = ['--mission', 'pack']
  const selected = () => {
    if (!attempt) throw new Error('Specify --attempt ID before the lab command')
    return [...mission, '--attempt', attempt]
  }
  const exec = (...args) => invoke([...selected(), 'exec', '--', ...args]).trim()
  const git = (...args) => exec('git', ...args)
  const swarm = (verb, ...params) => {
    const selector = [
      'progress',
      'status',
      'heartbeat',
      'release',
      'artifact',
      'ls',
      'read',
      'push',
    ].includes(verb)
      ? selected()
      : mission
    const data = JSON.parse(invoke([...selector, verb, ...params, '--json']))
    trace(verb, data)
    return data
  }
  const write = (path, value, expect) =>
    invoke(
      [...selected(), 'write', path, ...(expect ? ['--expect', expect] : []), '--json'],
      JSON.stringify(value) + '\n'
    )
  const [arg, other] = args
  switch (command) {
    case 'decide':
    case 'search':
    case 'gaps':
    case 'graph':
    case 'branch':
    case 'compare':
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
      scratch(other)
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
  const state = workspace.attempts.find((entry) => entry.id === attempt)
  if (
    state?.outcome !== 'active' ||
    !state.activeAgent ||
    state.pending ||
    // An unborn branch has no revision. The first commit closes that draft.
    (git('rev-parse', '--revs-only', 'HEAD') || null) !== state.base
  ) {
    throw new Error(
      'Use an active, unpublished draft. Check openswarm --attempt ID status before retrying'
    )
  }
  swarm('heartbeat')
  // Re-read live work immediately before expensive operations. Avoid advancing
  // the reader's changes cursor, which belongs to the worker.
  const active = swarm('active')
  const base = state.base === null ? null : swarm('inspect', state.base)
  process.stderr.write(
    JSON.stringify({
      active,
      disputed: base?.disputed ?? false,
      needsReview: base?.needsReview ?? false,
      notices:
        base?.backlinks.filter((edge) => ['corrects', 'refutes'].includes(edge.relation)) ?? [],
    }) + '\n'
  )
  const { record, complete, verify, source } = draft
  if (base && record?.types.includes('hypothesis') && !record.links.length) {
    throw new Error('Cite the closest contribution with --uses OID --why explanation')
  }
  let trial
  if (source) {
    const bytes = sourceBytes(swarm('read', scratch(source)))
    const rerun =
      verify ??
      (record?.types.includes('dispute')
        ? record.links.find((l) => l.relation === 'refutes').target
        : undefined)
    const target = rerun ? swarm('inspect', rerun) : null
    if (target) {
      if (
        target.types.some((t) =>
          ['hypothesis', 'dispute', 'verification', 'failure'].includes(t)
        ) ||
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
    if (!exact && !record.types.some((t) => ['dispute', 'failure'].includes(t))) {
      throw new Error('Round trip failed. Report it with lab failure or lab dispute')
    }
    swarm('heartbeat')
  } else if (command === 'run') throw new Error('Expected codec path')

  // Replace only unchanged, tracked evidence. Git rejects changed or untracked
  // records and our file writes also require the digest read from this worktree.
  const listing = swarm('ls', '.')
  if (listing.truncated) throw new Error('Review the guest worktree before publishing.')
  const present = (path) => listing.entries.some((e) => e.path === path)
  const records = ['swarm.json', 'trial.json']
  const expected = records.map((path) => (present(path) ? swarm('read', path).sha256 : undefined))
  const old = ['receipt.json', 'evidence.json'].filter(present)
  if (old.length) {
    git('diff', '--quiet', 'HEAD', '--', ...old)
    git('ls-files', '--error-unmatch', '--', ...old)
    git('rm', '--quiet', '--', ...old)
  }
  if (trial) {
    const pointer = swarm('artifact', 'add', source)
    if (pointer.sha256 !== trial.input.source) throw new Error('Source changed after evaluation')
    write('receipt.json', trial.receipt)
    records.push('receipt.json', 'evidence.json')
  }
  write('trial.json', trial?.input ?? {}, expected[1])
  write('swarm.json', record, expected[0])
  git('add', '--', ...records)
  git('commit', '-qm', 'Pack ' + record.types.join(', '))
  trace('commit', {
    id: state.id,
    base: state.base,
    oid: git('rev-parse', 'HEAD'),
    links: record.links,
  })
  return swarm('push', ...(complete ? ['--complete'] : []))
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2))))
} catch (error) {
  console.error(JSON.stringify({ error: error.message }))
  process.exitCode = 1
}
