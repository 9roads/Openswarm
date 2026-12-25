import { randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { digest } from '../lib/protocol.js'
import type { WorkspaceRecord } from '../types/cli.js'

class StateFile {
  static save(path: string, value: unknown) {
    const temp = path + '.' + randomUUID()
    writeFileSync(temp, JSON.stringify(value) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temp, path)
  }

  static read<T>(path: string): T {
    if (!existsSync(path) || !lstatSync(path).isFile())
      throw new Error('Run this inside a joined repository or active worktree')
    return JSON.parse(readFileSync(path, 'utf8'))
  }
}
export const { read, save } = StateFile

// Look up the current directory in private host state. Never pick an API origin
// (and therefore a credential) from a checkout's files or Git configuration.
export default class Workspace {
  readonly home = join(realpathSync(homedir()), '.local', 'state', 'openswarm')
  readonly directory = join(this.home, 'paths')
  readonly preference = join(this.home, 'default')
  readonly file: string

  constructor(readonly root = process.cwd()) {
    this.file = join(this.directory, digest(root))
  }

  // The target always contains an owner marker while a checkout is running.
  // POSIX rename cannot replace a nonempty directory, even across processes.
  static lockCheckout(path: string) {
    const token = process.pid + '-' + randomUUID()
    const draft = mkdtempSync(path + '.')
    const clear = (dir: string, file: string) => {
      // Only remove the unique marker we observed. If a new holder won
      // the race, its nonempty directory cannot be replaced or removed.
      try {
        unlinkSync(join(dir, file))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
      }
      try {
        rmdirSync(dir)
      } catch {}
    }
    try {
      writeFileSync(join(draft, token), '', { mode: 0o600 })
      if (existsSync(path)) {
        const owner = readdirSync(path)[0]
        if (owner && /^[1-9][0-9]*-[0-9a-f-]{36}$/.test(owner)) {
          try {
            process.kill(Number.parseInt(owner, 10), 0)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ESRCH') clear(path, owner)
          }
        }
      }
      renameSync(draft, path)
    } catch (error) {
      clear(draft, token)
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'ENOENT') throw error
      throw new Error('Investigation checkout in progress. Retry after it finishes.')
    }
    return () => clear(path, token)
  }

  // Different joined repositories can resume the same attempt. They share the
  // host registry and sandbox, so the lock must also live outside the repository.
  lockAttempt({ api, slug }: WorkspaceRecord, id: string) {
    return Workspace.lockCheckout(
      join(this.home, 'checkout-' + digest(JSON.stringify([api, slug, id])))
    )
  }

  get record() {
    if (!existsSync(this.file)) return undefined
    const saved = read<WorkspaceRecord>(this.file)
    if (saved.root !== this.root) throw new Error('Workspace path mismatch')
    return saved
  }

  list() {
    const paths = existsSync(this.directory) ? readdirSync(this.directory) : []
    const workspaces = paths
      .filter((p) => /^[0-9a-f]{64}$/.test(p))
      .map((p) => {
        const row = read<WorkspaceRecord>(join(this.directory, p))
        return { ...row, present: existsSync(row.root) }
      })
    return {
      default: existsSync(this.preference) ? read<string>(this.preference) : null,
      workspaces,
    }
  }

  register(record: WorkspaceRecord) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    if (this.root !== realpathSync(this.root) || record.root !== this.root)
      throw new Error('Use a canonical workspace path')
    save(this.file, record)
  }

  managed(api: string, slug: string) {
    const dir = join(homedir(), '.local', 'share', 'openswarm', 'workspaces', digest(api))
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    return join(realpathSync(dir), slug)
  }

  select() {
    const record = this.record
    if (!record) throw new Error('Select a joined research repository')
    save(this.preference, record.repository)
    return { default: record.repository, api: record.api, mission: record.slug }
  }

  handoff(note: string) {
    const record = this.record
    if (!record?.attempt || !note.trim() || note.length > 2000)
      throw new Error('Use a short handoff in an investigation worktree')
    save(this.file, { ...record, handoff: note })
    return { saved: record.attempt }
  }

  // A sibling may be missing, but its registration still protects its path.
  checkDestination(path: string) {
    let parent = path
    while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
    const target = join(realpathSync(parent), relative(parent, path))
    const overlaps = (other: string) =>
      target === other || target.startsWith(other + sep) || other.startsWith(target + sep)
    if (overlaps(this.home) || this.list().workspaces.some((w) => overlaps(w.root)))
      throw new Error('Keep each repository and worktree in a separate folder')
    return target
  }
}
