import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  appendFileSync,
  lstatSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { limits, oidPattern, reference, secretPattern, type MissionInfo } from '../lib/protocol.js'
import ResearchTree, { attributes, researchLimits } from '../lib/research_tree.js'
import { apiOrigin, createTrustedUrl } from './client.js'
import type { Attempt, AttemptState, Connection, WorkspaceRecord } from '../types/cli.js'
import Workspace, { read, save } from './workspace.js'

export class Git {
  constructor(readonly cwd = process.cwd()) {}

  run(
    args: string[],
    options: {
      config?: Record<string, string>
      input?: string
      env?: Record<string, string>
      max?: number
    } = {}
  ) {
    const config = {
      ...{
        'core.hooksPath': '/dev/null',
        'credential.helper': '',
        'http.followRedirects': 'false',
        'http.sslVerify': 'true',
        'submodule.recurse': 'false',
        'protocol.allow': 'never',
        'protocol.http.allow': 'always',
        'protocol.https.allow': 'always',
        'fetch.fsckObjects': 'true',
        'transfer.fsckObjects': 'true',
        'core.fsmonitor': 'false',
        'core.attributesFile': '/dev/null',
        'user.name': 'Swarm researcher',
        'user.email': 'anonymous@example.invalid',
      },
      ...options.config,
    }
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      SYSTEMROOT: process.env.SYSTEMROOT,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_CONFIG_COUNT: String(Object.keys(config).length),
      ...options.env,
    }
    Object.entries(config).forEach(([key, value], i) => {
      env['GIT_CONFIG_KEY_' + i] = key
      env['GIT_CONFIG_VALUE_' + i] = value
    })
    const child = spawnSync('git', args, {
      cwd: this.cwd,
      env,
      timeout: 60000,
      maxBuffer: options.max ?? 4 * 1024 * 1024,
      input: options.input,
      encoding: 'utf8',
    })
    if (child.status !== 0) {
      const reason = child.stderr?.match(/remote unpack failed: (.{1,140})/)?.[1]
      throw new Error(`git ${args[0]} failed${reason ? ': ' + reason : ''}`)
    }
    return child.stdout
  }

  get common() {
    return resolve(this.cwd, this.run(['rev-parse', '--git-common-dir']).trim())
  }
  get path() {
    return resolve(this.cwd, this.run(['rev-parse', '--git-dir']).trim(), 'swarm-attempt')
  }
  get root() {
    return resolve(this.run(['rev-parse', '--show-toplevel']).trim())
  }
  get head() {
    return this.run(['rev-parse', '--verify', 'HEAD']).trim()
  }

  connection() {
    const c = read<Connection>(join(this.common, 'swarm-mission'))
    if (c.api !== apiOrigin || !/^[-a-z0-9]+$/.test(c.slug))
      throw new Error('Mission origin changed')
    return c
  }

  // Both the host registration and Git's independent records must agree.
  workspace() {
    const record = new Workspace(this.cwd).record
    if (
      !record ||
      record.root !== this.root ||
      record.root !== realpathSync(this.root) ||
      this.common !== join(record.repository, '.git') ||
      realpathSync(this.common) !== this.common
    )
      throw new Error('Use the registered workspace root')
    const connection = this.connection()
    if (
      connection.api !== record.api ||
      connection.slug !== record.slug ||
      connection.seed !== record.seed ||
      connection.url !== record.url ||
      this.run(['config', '--local', '--get', 'remote.origin.url']).trim() !== record.url
    )
      throw new Error('Workspace mapping changed')
    if (
      record.attempt &&
      (!lstatSync(join(this.root, '.git')).isFile() ||
        this.path !== record.metadata ||
        realpathSync(this.path) !== this.path ||
        dirname(dirname(this.path)) !== join(this.common, 'worktrees') ||
        read<AttemptState>(this.path).id !== record.attempt ||
        this.run(['rev-parse', '--abbrev-ref', 'HEAD']).trim() !== 'HEAD')
    )
      throw new Error('Investigation worktree changed')
    return record
  }

  join(info: MissionInfo, dir: string, pseudonym?: string) {
    const url = createTrustedUrl(info.url)
    if (url.pathname !== '/' + info.repo + '.git') throw new Error('Unexpected repository path')
    if (existsSync(dir)) throw new Error('Destination already exists')
    if (info.filePolicy) dir = new Workspace().checkDestination(resolve(dir))
    this.run(['init', '--template=', '-q', '-b', 'main', '--', dir])
    const git = new Git(realpathSync(dir))
    git.run(['config', '--local', 'user.name', pseudonym ?? 'Swarm researcher'])
    git.run(['config', '--local', 'user.email', 'anonymous@example.invalid'])
    git.run(['config', '--local', 'core.hooksPath', '/dev/null'])
    if (info.filePolicy) git.configureLfs(info)
    git.fetch(info, info.seed)
    git.run(['update-ref', 'refs/heads/main', info.seed, '0'.repeat(40)])
    git.run(['read-tree', info.seed])
    const readme = git.run(['cat-file', 'blob', info.seed + ':README.md'], { max: 16384 })
    writeFileSync(join(git.cwd, 'README.md'), readme, { flag: 'wx' })
    if (info.filePolicy) {
      const trusted = git.run(['cat-file', 'blob', info.seed + ':.gitattributes'], { max: 256 })
      if (trusted !== attributes) throw new Error('Untrusted seed attributes')
      writeFileSync(join(git.cwd, '.gitattributes'), attributes, { flag: 'wx' })
    }
    const connection = {
      api: apiOrigin,
      url: info.url,
      seed: info.seed,
      slug: info.slug,
    }
    save(join(git.common, 'swarm-mission'), connection)
    if (info.filePolicy) {
      mkdirSync(join(git.common, 'info'), { recursive: true })
      appendFileSync(join(git.common, 'info', 'exclude'), '\n/scratch/\n__pycache__/\n')
      git.installInstructions(info.slug)
      new Workspace(git.cwd).register({ ...connection, root: git.cwd, repository: git.cwd })
    }
    return {
      path: git.cwd,
      seed: info.seed,
      mission: info.slug,
      notice: 'Git author metadata is public. This workspace uses a pseudonym.',
    }
  }

  // Git shares info/exclude between worktrees, but each root needs its own
  // instructions from the verified CLI release, outside the research tree.
  installInstructions(slug: string) {
    if (slug !== 'beyond-neptune') return
    const info = join(this.common, 'info')
    const exclude = join(info, 'exclude')
    const stat = lstatSync(exclude, { throwIfNoEntry: false })
    if (!lstatSync(info).isDirectory() || (stat && (!stat.isFile() || stat.nlink !== 1)))
      throw new Error('Unsafe Git exclude file')
    const rules = stat ? readFileSync(exclude, 'utf8').split(/\r?\n/) : []
    const files = {
      'AGENTS.md': readFileSync(join(import.meta.dirname, 'beyond-neptune.md'), 'utf8'),
      'CLAUDE.md': '@AGENTS.md\n',
    }
    const missing = Object.keys(files)
      .map((name) => '/' + name)
      .filter((rule) => !rules.includes(rule))
    if (missing.length) appendFileSync(exclude, '\n' + missing.join('\n') + '\n')
    for (const [name, content] of Object.entries(files)) {
      const file = join(this.cwd, name)
      const local = lstatSync(file, { throwIfNoEntry: false })
      if (!local) writeFileSync(file, content, { flag: 'wx' })
      else if (!local.isFile() || local.nlink !== 1 || readFileSync(file, 'utf8') !== content)
        throw new Error(
          `Conflicting instructions at ${file}. Review and move the file before retrying.`
        )
    }
  }

  configureLfs(info: MissionInfo) {
    if (!ResearchTree.accepts(info.filePolicy)) throw new Error('Unsupported file policy')
    const endpoint = apiOrigin + '/api/v1/missions/' + info.slug + '/info/lfs'
    const config = {
      'remote.origin.url': info.url,
      'lfs.url': endpoint,
      ['lfs.' + endpoint + '.access']: 'basic',
      'credential.useHttpPath': 'true',
      'credential.helper': '',
      'lfs.concurrenttransfers': '2',
      'lfs.basictransfersonly': 'true',
      'filter.lfs.clean': 'git-lfs clean -- %f',
      'filter.lfs.smudge': 'git-lfs smudge --skip -- %f',
      'filter.lfs.process': 'git-lfs filter-process --skip',
      'filter.lfs.required': 'true',
    }
    for (const [k, v] of Object.entries(config)) this.run(['config', '--local', k, v])
    this.run([
      'config',
      '--local',
      'credential.' + endpoint + '.helper',
      '!git swarm lfs-credentials',
    ])
  }

  requireLfs() {
    try {
      this.run(['lfs', 'version'])
    } catch {
      throw new Error(
        'Install Git LFS to work with data/ files. No global installation of Git hooks is needed.'
      )
    }
  }

  fetch(info: MissionInfo, oid: string) {
    const url = createTrustedUrl(info.url)
    if (url.pathname !== '/' + info.repo + '.git') throw new Error('Unexpected repository path')
    const ref = reference(oid, info.seed)
    this.run(
      ['fetch', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', info.url, ref],
      { config: { 'protocol.version': '2' } }
    )
    if (this.run(['rev-parse', 'FETCH_HEAD']).trim() !== oid)
      throw new Error('Fetched a different tip')
  }

  worktree(info: MissionInfo, attempt: Attempt, dir?: string) {
    if (attempt.outcome !== 'active') throw new Error('Attempt already closed')
    const registered = info.filePolicy ? this.workspace() : undefined
    const unlock = registered && new Workspace(this.cwd).lockAttempt(registered, attempt.id)
    try {
      return this.#checkout(info, attempt, dir, registered)
    } finally {
      unlock?.()
    }
  }

  #checkout(info: MissionInfo, attempt: Attempt, dir?: string, registered?: WorkspaceRecord) {
    if (registered) this.installInstructions(registered.slug)
    let path = resolve(
      dir ?? join(dirname(this.root), basename(this.root) + '-' + attempt.id.slice(0, 8))
    )
    if (existsSync(path)) {
      const current = new Git(path)
      const marker = join(path, '.git')
      if (
        lstatSync(path).isDirectory() &&
        existsSync(marker) &&
        lstatSync(marker).isFile() &&
        current.root === path &&
        current.common === this.common &&
        existsSync(current.path) &&
        read<AttemptState>(current.path).id === attempt.id &&
        (!registered || current.workspace().attempt === attempt.id)
      ) {
        if (registered) current.installInstructions(registered.slug)
        return { ...attempt, path }
      }
      throw new Error('Worktree destination already exists')
    }
    if (registered) {
      const workspace = new Workspace()
      if (
        workspace
          .list()
          .workspaces.some(
            (w) =>
              w.api === registered.api &&
              w.slug === registered.slug &&
              w.attempt === attempt.id &&
              w.present
          )
      )
        throw new Error('This investigation already has a worktree. Check git swarm workspace.')
      path = workspace.checkDestination(path)
    }
    this.fetch(info, attempt.base)
    const files = attempt.base === info.seed ? {} : this.files(info, attempt.base)
    this.run(['worktree', 'add', '--detach', '--no-checkout', '--', path, attempt.base])
    const git = new Git(realpathSync(path))
    if (info.filePolicy) {
      if (attempt.base === info.seed) files['.gitattributes'] = attributes
      git.materialize(info, attempt.base, files)
    } else git.run(['read-tree', '--empty'])
    for (const [name, value] of Object.entries(info.draft)) {
      if (info.filePolicy && files[name] !== undefined) continue
      const content = files[name] ?? JSON.stringify(value, null, 2) + '\n'
      writeFileSync(join(path, name), content, { flag: 'wx' })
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
        ? [
            {
              target: attempt.base,
              relation: 'verifies',
              why: 'Recheck the exact published input.',
            },
          ]
        : propose
          ? [
              {
                target: attempt.base,
                relation: 'builds_on',
                why: 'Closest work or starting point.',
              },
            ]
          : files['swarm.json'] && JSON.parse(files['swarm.json']).kind === 'hypothesis'
            ? [
                {
                  target: attempt.base,
                  relation: 'tests',
                  why: 'Describe which prediction this tests.',
                },
              ]
            : [],
    }
    save(join(path, 'swarm.json'), draft)
    save(git.path, attempt)
    if (registered) {
      const { api, slug, url, seed, repository } = registered
      new Workspace(git.cwd).register({
        api,
        slug,
        url,
        seed,
        repository,
        root: git.cwd,
        attempt: attempt.id,
        metadata: git.path,
      })
    }
    return { ...attempt, path: git.cwd }
  }

  materialize(info: MissionInfo, tip: string, files: Record<string, string>) {
    if (!ResearchTree.accepts(info.filePolicy)) throw new Error('Unsupported file policy')
    this.run(['read-tree', tip])
    if (tip === info.seed) this.run(['update-index', '--force-remove', '--', 'README.md'])
    // The worktree was just created with --no-checkout. Materialize only
    // validated, regular UTF-8 blobs. No smudge, hooks, modes or symlinks.
    for (const [name, text] of Object.entries(files)) {
      let dir = this.cwd
      for (const part of name.split('/').slice(0, -1)) {
        dir = join(dir, part)
        if (!existsSync(dir)) mkdirSync(dir)
        if (!lstatSync(dir).isDirectory()) throw new Error('Unsafe worktree directory')
      }
      writeFileSync(join(this.cwd, name), text, { flag: 'wx', mode: 0o644 })
    }
    this.installInstructions(info.slug)
  }

  checkout(info: MissionInfo, tip: string, dir: string) {
    if (!info.filePolicy || tip === info.seed)
      throw new Error('Select a published research contribution')
    if (existsSync(dir)) throw new Error('Destination already exists')
    const path = new Workspace().checkDestination(resolve(dir))
    this.fetch(info, tip)
    const files = this.files(info, tip)
    this.run(['worktree', 'add', '--detach', '--no-checkout', '--', path, tip])
    new Git(path).materialize(info, tip, files)
    return { path, oid: tip }
  }

  researchFiles(info: MissionInfo, tip: string) {
    if (!ResearchTree.accepts(info.filePolicy)) throw new Error('Unsupported file policy')
    const entries = this.run(['ls-tree', '-rtz', tip], { max: 32768 }).split('\0').filter(Boolean)
    if (entries.length + 2 > limits.objects) throw new Error('Too many files or directories')
    const directories: string[] = []
    const contents = new Map<string, string>()
    let total = 0
    for (const line of entries) {
      const match = /^(040000 tree|100644 blob) ([a-f0-9]{40})\t([^\0]+)$/.exec(line)
      if (!match) throw new Error('Only directories and non-executable regular files are supported')
      const [, mode, id, path] = match
      if (
        info.slug === 'beyond-neptune' &&
        /(^|\/)(AGENTS(\.override)?|CLAUDE(\.local)?)\.md$/i.test(path)
      )
        throw new Error('Research cannot supply agent instructions')
      if (mode === '040000 tree') {
        directories.push(path)
        continue
      }
      const size = Number(this.run(['cat-file', '-s', id]))
      const max = info.files.includes(path) ? limits.record : researchLimits.text
      total += size
      if (size > max || total > researchLimits.inline || contents.has(path))
        throw new Error('Oversized or duplicate entry. Use Git LFS in data/.')
      const content = this.run(['cat-file', 'blob', id], { max })
      const entry = ResearchTree.describe(path, Buffer.from(content))
      if (entry.blob !== id || entry.bytes !== size)
        throw new Error('Expected a UTF-8 research file')
      if (info.files.includes(path)) JSON.parse(content)
      contents.set(path, content)
    }
    const files = Object.fromEntries(contents)
    const tree = this.manifest(info, files)
    if (directories.some((dir) => !tree.entries.some((e) => e.path.startsWith(dir + '/'))))
      throw new Error('Empty tree')
    // Fail before registering a destination so installing LFS and retrying is safe.
    if (tree.objects.length) this.requireLfs()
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

  files(info: MissionInfo, tip: string): Record<string, string> {
    if (!oidPattern.test(tip)) throw new Error('Invalid tip')
    if (info.filePolicy) return this.researchFiles(info, tip)
    const result: Record<string, string> = {}
    const entries = this.run(['ls-tree', '-z', tip], { max: 8192 }).split('\0').filter(Boolean)
    for (const entry of entries) {
      const match = /^100644 blob ([0-9a-f]{40})\t([a-z]+\.json)$/.exec(entry)
      if (!match || !info.files.includes(match[2]) || Object.hasOwn(result, match[2]))
        throw new Error('Unexpected file or mode')
      const [, id, name] = match
      if (Number(this.run(['cat-file', '-s', id])) > limits.record)
        throw new Error('Record too large. Use artifact add or push --externalize where allowed.')
      const content = this.run(['cat-file', 'blob', id], { max: limits.record })
      JSON.parse(content)
      if (secretPattern.test(content)) throw new Error('Potential secret')
      result[name] = content
    }
    return result
  }

  preflight(info: MissionInfo, state: AttemptState, tip: string) {
    if (this.run(['rev-list', '--parents', '-1', tip]).trim() !== tip + ' ' + state.base)
      throw new Error(
        'Expected exactly one commit on this base. Use git swarm squash explicitly for longer experiments.'
      )
    const commit = this.run(['cat-file', 'commit', tip], { max: limits.record })
    if (secretPattern.test(commit)) throw new Error('Potential secret')
    const files = this.files(info, tip)
    if (info.filePolicy && !info.lfsWrites && Object.keys(files).some((p) => p.startsWith('data/')))
      throw new Error('LFS writes are paused for this mission')
    if (this.run(['status', '--porcelain', '--untracked-files=normal']))
      throw new Error('Commit or move dirty files before pushing')
    if (!files['swarm.json'] || Object.keys(info.draft).some((name) => !files[name]))
      throw new Error('Missing mission files')
    return files
  }

  push(url: string, tip: string, ref: string, ticket: string) {
    createTrustedUrl(url)
    if (!oidPattern.test(tip) || ref !== 'refs/swarm/c/' + tip) throw new Error('Invalid grant')
    // Use a clean, disposable bare repo to prevent local URL rewrites, hooks,
    // push settings or credential helpers from ever seeing a ticket.
    const temp = mkdtempSync(join(tmpdir(), 'swarm-send-'))
    try {
      const git = new Git(temp)
      git.run(['init', '--bare', '--template=', '-q'])
      const result = git.run(
        ['push', '--porcelain', '--force-with-lease=' + ref + ':', url, tip + ':' + ref],
        {
          config: { ['http.' + url + '.extraheader']: 'Authorization: Bearer ' + ticket },
          env: { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(this.common, 'objects') },
        }
      )
      const ok = result
        .split('\n')
        .some((line) => ['*', '='].includes(line[0]) && line.split('\t')[1]?.endsWith(':' + ref))
      if (!ok) throw new Error('Missing per-ref acknowledgement')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }

  squash(state: AttemptState, tip: string, tree?: string) {
    if (
      state.pending ||
      this.run(['status', '--porcelain']) ||
      this.run(['rev-parse', '--abbrev-ref', 'HEAD']).trim() !== 'HEAD'
    ) {
      throw new Error('Use a clean detached worktree without pending publication')
    }
    this.run(['merge-base', '--is-ancestor', state.base, tip])
    const original = 'refs/swarm/local/' + randomUUID()
    this.run(['update-ref', original, tip])
    const newTree = tree ?? this.run(['rev-parse', tip + '^{tree}']).trim()
    const next = this.run([
      'commit-tree',
      newTree,
      '-p',
      state.base,
      '-m',
      'Consolidate unpublished experiment',
    ]).trim()
    this.run(['update-ref', 'HEAD', next, tip])
    return { tip: next, original }
  }
}
