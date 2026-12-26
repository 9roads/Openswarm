import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join, posix } from 'node:path'
import { digest, limits, oidPattern, secretPattern, type MissionInfo } from '../lib/protocol.js'
import ResearchTree, { attributes, researchLimits } from '../lib/research_tree.js'
import type { Attempt, AttemptState } from '../types/cli.js'
import type { Guest, GuestOptions } from '../types/guest.js'
import GitTransport from './git_transport.js'
import Workspace, { State } from './workspace.js'

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export class Git {
  constructor(
    readonly guest: Guest,
    // These are host journal paths only. Every Git object and worktree lives in the VM.
    readonly common: string,
    readonly path: string
  ) {}

  get root() {
    return this.guest.root
  }

  #git(args: string[], options: GuestOptions = {}) {
    return this.guest.run(
      [
        '/usr/bin/git',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'credential.helper=',
        '-c',
        'protocol.allow=never',
        '-c',
        'submodule.recurse=false',
        ...args,
      ],
      { ...options, env: { ...options.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_LFS_SKIP_SMUDGE: '1' } }
    )
  }

  async run(args: string[], options: GuestOptions = {}) {
    return utf8.decode(await this.#git(args, options))
  }

  async #currentHead() {
    const raw = await this.run(['rev-parse', '--revs-only', 'HEAD'])
    if (raw === '') return null
    const tip = raw.trim()
    if (!oidPattern.test(tip)) throw new Error('Invalid local tip')
    return tip
  }

  async head() {
    const tip = await this.#currentHead()
    if (!tip) throw new Error('Create a research commit first.')
    return tip
  }

  async diff() {
    const head = await this.#currentHead()
    const status = await this.run(['status', '--short'])
    // An unborn investigation has an empty tree before its first commit.
    const base = head ?? createHash('sha1').update('tree 0\0').digest('hex')
    const diff = await this.run(['diff', '--no-ext-diff', '--no-textconv', base, '--'])
    return { head, status, text: status + diff }
  }

  async #workspace(action: string, fields: object = {}) {
    const { repo, root, home } = this.guest
    const reply = await this.guest.run(
      [
        '/opt/openswarm/bin/python3',
        '-I',
        '-B',
        '/opt/openswarm/git_workspace.py',
        action,
        repo,
        root,
        home,
      ],
      {
        cwd: posix.dirname(repo),
        input: JSON.stringify(fields),
        max: 64,
        // Inspect every worktree in one dispatch, within the VM's remaining command budget.
        timeoutMs: action === 'inspect' ? this.guest.timeoutMs : undefined,
      }
    )
    const status = reply.toString().trim()
    if (status !== 'ready' && status !== 'pending') throw new Error('Invalid Git workspace state')
    return status === 'ready'
  }

  async check() {
    if (!(await this.#workspace('check'))) throw new Error('Incomplete guest workspace')
  }

  // Only the host can recognize the original target of a managed ref. A
  // matching prefix alone must never authorize deletion of a user's branch.
  get #refs() {
    const file = join(this.common, 'managed-refs')
    return existsSync(file) ? State.read<Record<string, string>>(file) : {}
  }

  async #remember(ref: string, oid: string) {
    // A sibling can squash its draft while this agent fetches instructions.
    const unlock = await Workspace.reserve(join(this.common, 'managed-refs.lock'))
    try {
      const refs = this.#refs
      if (refs[ref] === oid) return
      State.save(join(this.common, 'managed-refs'), { ...refs, [ref]: oid })
    } finally {
      unlock()
    }
  }

  async #fetch(transport: GitTransport, oid: string) {
    if (!oidPattern.test(oid)) throw new Error('Invalid fetch target')
    // The guest may update the ref even if its final reply never arrives.
    // Inspection still requires the exact target from the coordinator.
    await this.#remember('refs/swarm/fetch/' + oid, oid)
    await transport.fetch(oid)
  }

  // Only the host knows which bytes came from the verified base and the CLI.
  // Save their hashes before dispatch so a lost guest reply is recoverable.
  #rememberDraft(id: string, base: string | null, files: Record<string, string>, tracked: boolean) {
    const records = tracked ? { 'swarm.json': files['swarm.json'] } : files
    const hashes = Object.entries(records).map(([name, text]) => [name, digest(text)])
    State.save(join(this.common, 'draft-' + id), {
      base,
      tracked,
      hashes: Object.fromEntries(hashes),
    })
  }

  async inspectRemoval(attempts: AttemptState[]) {
    if (this.root !== this.guest.repo) throw new Error('Inspect the mission repository first')
    const ready = await this.#workspace('inspect', {
      attempts: Object.fromEntries(
        attempts.map((attempt) => {
          const { id, base, outcome } = attempt
          const closed = ['released', 'expired', 'lease_lost'].includes(outcome)
          const file = join(this.common, 'draft-' + id)
          const draft =
            closed && existsSync(file) ? State.read<{ base: string | null }>(file) : undefined
          return [
            id,
            {
              base,
              incomplete: closed && attempt.ready === false,
              draft: draft?.base === base ? draft : undefined,
            },
          ]
        })
      ),
      refs: this.#refs,
    })
    if (!ready) throw new Error('Cannot verify all worktrees. Preserve the mission disk.')
  }

  async join(info: MissionInfo, pseudonym?: string) {
    if (this.root !== this.guest.repo) throw new Error('Join from the mission repository')
    if (info.filePolicy && !ResearchTree.accepts(info.filePolicy))
      throw new Error('Unsupported file policy')
    const existing = await this.#workspace('init', { username: pseudonym ?? 'Swarm researcher' })
    if (existing && pseudonym !== undefined) {
      const author = await this.run(['config', '--local', '--get', 'user.name'], { max: 512 })
      if (author !== pseudonym + '\n')
        throw new Error(
          'This shared VM uses a different public pseudonym. Confirm the shared name before joining without --pseudonym.'
        )
    }
    await this.readme(info)
    return {
      path: this.root,
      instructions: info.instructions,
      mission: info.slug,
      editorScreening: info.screening ? (info.screeningExempt ? 'exempt' : 'required') : 'disabled',
      screeningExemptUntil: info.screeningExemptUntil,
      existing,
      notice: 'Git author metadata is public. All agents on this disk share one pseudonym.',
    }
  }

  async readme(info: MissionInfo) {
    await this.check()
    // Resolve main through the authenticated mission response on every read.
    // Fetch by its current mapping without checking out files or moving a draft.
    await this.#fetch(new GitTransport(this.guest, info), info.instructions)
    const { root } = await this.#commit(info.instructions)
    const entries = await this.#entries(root, false)
    const oid = entries.get('README.md')
    if (!oid || entries.size !== 1) throw new Error('Expected only README.md on main')
    const [blob] = await this.#objects('blob', [oid], limits.record)
    const text = utf8.decode(blob)
    if (!text.trim() || secretPattern.test(text)) throw new Error('Invalid mission instructions')
    return text
  }

  async requireLfs() {
    try {
      await this.guest.run(['/usr/bin/git-lfs', 'version'], { cwd: this.guest.repo })
    } catch {
      throw new Error('Guest Git LFS unavailable. Check openswarm doctor before retrying.')
    }
  }

  async worktree(info: MissionInfo, attempt: Attempt) {
    if (attempt.outcome !== 'active') throw new Error('Attempt already closed')
    if (
      !/^[a-z0-9-]{1,64}$/.test(attempt.id) ||
      this.root !== posix.join(posix.dirname(this.guest.repo), 'attempts', attempt.id)
    )
      throw new Error('Attempt path mismatch')
    const result = { ...attempt, path: this.root }
    if (await this.#workspace('probe')) return result
    const oid = attempt.base
    if (oid === null && attempt.activity === 'verify')
      throw new Error('Verification needs a published contribution.')
    if (oid !== null) await this.#fetch(new GitTransport(this.guest, info), oid)
    const source: Record<string, string> = oid === null ? {} : await this.files(info, oid)
    const files: Record<string, string> = {}
    if (info.filePolicy) {
      if (oid === null) files['.gitattributes'] = attributes
      else Object.assign(files, source)
    }
    for (const [name, value] of Object.entries(info.draft)) {
      if (!/^[a-z]+\.json$/.test(name) || !info.files.includes(name))
        throw new Error('Invalid mission draft path')
      files[name] = source[name] ?? JSON.stringify(value, null, 2) + '\n'
    }
    const replication = attempt.activity === 'verify'
    const propose = attempt.activity === 'explore'
    const draft = {
      v: 1,
      scope: attempt.scope,
      kind: replication ? 'verification' : propose ? 'hypothesis' : 'result',
      metadata: propose ? { difference: '', test: '' } : undefined,
      summary: '',
      links: replication
        ? [{ target: oid, relation: 'verifies', why: 'Recheck the exact published input.' }]
        : propose && oid !== null
          ? [{ target: oid, relation: 'builds_on', why: 'Closest work or starting point.' }]
          : source['swarm.json'] && JSON.parse(source['swarm.json']).kind === 'hypothesis'
            ? [{ target: oid, relation: 'tests', why: 'Describe which prediction this tests.' }]
            : [],
    }
    files['swarm.json'] = JSON.stringify(draft) + '\n'
    this.#rememberDraft(attempt.id, oid, files, Boolean(info.filePolicy) && oid !== null)
    await this.#workspace('snapshot', {
      oid,
      files,
      index: Boolean(info.filePolicy),
    })
    await this.check()
    return result
  }

  async checkout(info: MissionInfo, tip: string) {
    if (
      !oidPattern.test(tip) ||
      tip === info.instructions ||
      this.root !== posix.join(posix.dirname(this.guest.repo), 'fetches', tip)
    )
      throw new Error('Select a published contribution')
    const existing = await this.#workspace('probe')
    if (!existing) {
      await this.#fetch(new GitTransport(this.guest, info), tip)
      const files = await this.files(info, tip)
      await this.#workspace('snapshot', { oid: tip, files, index: true })
    }
    await this.check()
    return { path: this.root, oid: tip, existing }
  }

  // Parse bounded, binary Git objects and verify their IDs independently of
  // the guest. Batched cat-file avoids two SDK round trips per research blob.
  async #objects(kind: 'commit' | 'tree' | 'blob', ids: string[], max: number) {
    if (!ids.length || ids.some((id) => !oidPattern.test(id))) throw new Error('Invalid Git object')
    const raw = await this.#git(['cat-file', '--batch', '--buffer'], {
      cwd: this.guest.repo,
      input: ids.join('\n') + '\n',
      max: max + ids.length * 80,
    })
    let offset = 0
    const contents = ids.map((id) => {
      const end = raw.indexOf(10, offset)
      if (end < 0 || end - offset > 78) throw new Error('Missing Git object')
      const header = raw.toString('latin1', offset, end)
      const size = Number(header.split(' ')[2])
      if (
        header !== id + ' ' + kind + ' ' + size ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > max
      )
        throw new Error('Unexpected Git object type or size')
      const bytes = raw.subarray(end + 1, end + 1 + size)
      offset = end + 1 + size
      if (
        raw[offset++] !== 10 ||
        createHash('sha1')
          .update(kind + ' ' + size + '\0')
          .update(bytes)
          .digest('hex') !== id
      )
        throw new Error('Git object digest mismatch')
      return bytes
    })
    if (offset !== raw.length) throw new Error('Unexpected Git objects')
    return contents
  }

  async #entries(tree: string, research: boolean) {
    const files = new Map<string, string>()
    let directories = [{ id: tree, path: '' }]
    let count = 2 // commit and root tree
    while (directories.length) {
      const level = directories
      directories = []
      const trees = await this.#objects(
        'tree',
        level.map(({ id }) => id),
        32768
      )
      for (const [i, bytes] of trees.entries()) {
        if (!bytes.length) throw new Error('Empty tree')
        let offset = 0
        let previous = ''
        const names = new Set<string>()
        while (offset < bytes.length) {
          const end = bytes.indexOf(0, offset)
          if (end < 0 || end + 21 > bytes.length || ++count > limits.objects)
            throw new Error('Invalid or oversized Git tree')
          const match = /^(100644|40000) ([^/]+)$/.exec(utf8.decode(bytes.subarray(offset, end)))
          if (!match) throw new Error('Expected directories and non-executable regular files only')
          const [, mode, name] = match
          const order = mode === '40000' ? name + '/' : name
          if (order <= previous || names.has(name)) throw new Error('Noncanonical Git tree')
          names.add(name)
          previous = order
          const path = level[i].path + name
          const id = bytes.toString('hex', end + 1, end + 21)
          offset = end + 21
          if (
            path.length > researchLimits.path ||
            path.split('/').length > researchLimits.depth + 1 ||
            name === '..' ||
            name === '.' ||
            name.toLowerCase() === '.git'
          )
            throw new Error('Invalid snapshot path')
          if (mode === '40000') {
            if (!research) throw new Error('Unexpected directory')
            directories.push({ id, path: path + '/' })
            continue
          }
          if (files.has(path) || files.size >= researchLimits.files)
            throw new Error('Duplicate or excess files')
          files.set(path, id)
        }
      }
    }
    return files
  }

  async #blobSizes(info: MissionInfo, entries: Map<string, string>) {
    // A large unpublished evidence file is a normal case for --externalize.
    // Reject it before cat-file tries to stream its entire content to the CLI.
    const checks = await this.run(['cat-file', '--batch-check', '--buffer'], {
      cwd: this.guest.repo,
      input: [...entries.values()].join('\n') + '\n',
      max: entries.size * 80,
    })
    const rows = checks.trimEnd().split('\n')
    if (rows.length !== entries.size) throw new Error('Missing Git blob metadata')
    let total = 0
    for (const [i, [path, oid]] of [...entries].entries()) {
      const size = Number(rows[i].split(' ')[2])
      if (rows[i] !== oid + ' blob ' + size || !Number.isSafeInteger(size) || size < 0)
        throw new Error('Unexpected Git blob metadata')
      if (info.files.includes(path) && size > limits.record)
        throw new Error('Record too large. Use artifact add or push --externalize where allowed.')
      total += size
      if (size > researchLimits.text || total > researchLimits.inline)
        throw new Error('Oversized research files. Use Git LFS in data/.')
    }
  }

  async #commit(tip: string) {
    const [raw] = await this.#objects('commit', [tip], limits.record)
    const commit = utf8.decode(raw)
    const root = /^tree ([a-f0-9]{40})\n/.exec(commit)?.[1]
    if (!root || secretPattern.test(commit)) throw new Error('Invalid commit or potential secret')
    return { commit, root }
  }

  async snapshot(info: MissionInfo, tip: string) {
    if (info.filePolicy && !ResearchTree.accepts(info.filePolicy))
      throw new Error('Unsupported file policy')
    const { commit, root } = await this.#commit(tip)
    const entries = await this.#entries(root, Boolean(info.filePolicy))
    const names = [...entries.keys()]
    for (const path of names) {
      if (/(^|\/)(AGENTS(\.override)?|CLAUDE(\.local)?)\.md$/i.test(path))
        throw new Error('Research cannot supply agent instructions')
      if (!info.filePolicy && (!/^[a-z]+\.json$/.test(path) || !info.files.includes(path)))
        throw new Error('Unexpected mission record')
    }
    await this.#blobSizes(info, entries)
    const blobs = await this.#objects('blob', [...entries.values()], researchLimits.inline)
    const files = Object.fromEntries(
      names.map((path, i) => {
        const blob = blobs[i]
        const record = info.files.includes(path)
        if (blob.length > (record ? limits.record : researchLimits.text))
          throw new Error('Record too large. Use artifact add or push --externalize where allowed.')
        const content = utf8.decode(blob)
        if (secretPattern.test(content)) throw new Error('Potential secret')
        if (record) JSON.parse(content)
        return [path, content]
      })
    ) as Record<string, string>
    if (info.filePolicy && files['.gitattributes'] !== attributes)
      throw new Error('Untrusted attributes')
    if (info.filePolicy && this.manifest(info, files).objects.length) await this.requireLfs()
    return { commit, files }
  }

  async files(info: MissionInfo, tip: string) {
    const { files } = await this.snapshot(info, tip)
    return files
  }

  manifest(info: MissionInfo, files: Record<string, string>) {
    const tree = new ResearchTree(
      Object.keys(files)
        .sort()
        .map((path) => ResearchTree.describe(path, Buffer.from(files[path])))
    )
    if (!tree.valid(info.files))
      throw new Error('Invalid research tree, paths, limits or .gitattributes')
    return tree
  }

  async preflight(info: MissionInfo, state: AttemptState, tip: string) {
    await this.check()
    const { commit, files } = await this.snapshot(info, tip)
    const headers = commit.split('\n\n', 1)[0].split('\n')
    if (
      headers.length !== (state.base === null ? 3 : 4) ||
      (state.base !== null && headers[1] !== 'parent ' + state.base) ||
      !headers.at(-2)?.startsWith('author ') ||
      !headers.at(-1)?.startsWith('committer ')
    )
      throw new Error(
        'Expected exactly one commit on this base. Use openswarm squash explicitly for longer experiments.'
      )
    if (info.filePolicy && !info.lfsWrites && Object.keys(files).some((p) => p.startsWith('data/')))
      throw new Error('LFS writes are paused for this mission')
    if (!files['swarm.json'] || Object.keys(info.draft).some((name) => !files[name]))
      throw new Error('Missing mission files')
    if (
      (await this.head()) !== tip ||
      (await this.run(['status', '--porcelain', '--untracked-files=normal']))
    )
      throw new Error('Commit or move dirty files before pushing')
    return files
  }

  async push(info: MissionInfo, tip: string, ref: string, ticket: string) {
    await this.check()
    return new GitTransport(this.guest, info).push(tip, ref, ticket)
  }

  async nextDraft(state: AttemptState, tip: string) {
    const draft =
      JSON.stringify({ v: 1, kind: 'result', scope: state.scope, summary: '', links: [] }) + '\n'
    this.#rememberDraft(state.id, tip, { 'swarm.json': draft }, true)
    await this.#workspace('draft', { oid: tip, draft })
  }

  async squash(state: AttemptState, tip: string, tree?: string) {
    await this.check()
    if (
      state.pending ||
      !oidPattern.test(tip) ||
      (state.base !== null && !oidPattern.test(state.base)) ||
      (tree !== undefined && !oidPattern.test(tree)) ||
      (await this.head()) !== tip ||
      (await this.run(['status', '--porcelain']))
    )
      throw new Error('Use a clean worktree without pending publication')
    if (state.base !== null) await this.run(['merge-base', '--is-ancestor', state.base, tip])
    const original = 'refs/swarm/local/' + randomUUID()
    // A client killed after update-ref must still recognize its own backup.
    await this.#remember(original, tip)
    await this.run(['update-ref', original, tip, '0'.repeat(40)])
    const treeId = tree ?? (await this.run(['rev-parse', tip + '^{tree}']))
    const newTree = treeId.trim()
    if (!oidPattern.test(newTree)) throw new Error('Invalid consolidated tree')
    const commit = await this.run([
      'commit-tree',
      newTree,
      ...(state.base === null ? [] : ['-p', state.base]),
      '-m',
      'Consolidate unpublished experiment',
    ])
    const next = commit.trim()
    if (!oidPattern.test(next)) throw new Error('Invalid consolidated commit')
    await this.run(['update-ref', 'HEAD', next, tip])
    return { tip: next, original }
  }
}
