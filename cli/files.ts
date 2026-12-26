import { digest, limits, type MissionInfo } from '../lib/protocol.js'
import { researchLimits } from '../lib/research_tree.js'
import type { Guest } from '../types/guest.js'

// These commands need descriptor-relative file access, so even reads and listings
// go through the same guest helper. A host path is never a fallback destination.
export default class GuestFiles {
  constructor(
    private guest: Guest,
    private mission: MissionInfo
  ) {}

  async #request<T>(operation: string, fields: object, input?: Buffer): Promise<T> {
    const options = {
      ...fields,
      root: this.guest.root,
      home: this.guest.home,
      records: this.mission.files,
      limits: { ...researchLimits, record: limits.record },
      // An interrupted SDK input stream must never create a shorter file.
      inputSha256: input && digest(input),
    }
    const result = await this.guest.run(
      [
        '/opt/openswarm/bin/python3',
        '-I',
        '-B',
        '/opt/openswarm/files.py',
        operation,
        JSON.stringify(options),
      ],
      { input, max: 2 * 1024 * 1024 }
    )
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result))
  }

  list(path = '.') {
    return this.#request<{
      path: string
      entries: { path: string; kind: 'file' | 'directory' | 'blocked'; bytes: number }[]
      truncated: boolean
    }>('ls', { path })
  }

  async read(path: string, lines?: string) {
    const result = await this.#request<{
      path: string
      text: string
      sha256: string
      bytes: number
      truncated: boolean
    }>('read', { path, lines })
    if (
      result.path !== path ||
      typeof result.text !== 'string' ||
      !/^[a-f0-9]{64}$/.test(result.sha256) ||
      !Number.isSafeInteger(result.bytes) ||
      result.bytes < Buffer.byteLength(result.text) ||
      typeof result.truncated !== 'boolean' ||
      (!lines &&
        !result.truncated &&
        (result.bytes !== Buffer.byteLength(result.text) || digest(result.text) !== result.sha256))
    )
      throw new Error('Invalid guest file response')
    return result
  }

  async write(path: string, input: Buffer, expect?: string, parents = false) {
    const result = await this.#request<{ path: string; sha256: string; bytes: number }>(
      'write',
      { path, expect, parents },
      input
    )
    if (result.path !== path || result.bytes !== input.length || result.sha256 !== digest(input))
      throw new Error('Guest write did not confirm the requested file. Read it again.')
    return result
  }

  edit(path: string, input: Buffer, expect: string) {
    return this.#request<{ path: string; sha256: string; bytes: number }>(
      'edit',
      { path, expect },
      input
    )
  }

  patch(input: Buffer) {
    return this.#request<{ files: { path: string; sha256: string | null }[] }>('patch', {}, input)
  }

  clean() {
    return this.#request<{ removed: string }>('clean', {})
  }

  recipe(script: string, args: string[]) {
    if (
      !script?.startsWith('research/') ||
      !script.endsWith('.py') ||
      script.length > researchLimits.path ||
      script.split('/').length > researchLimits.depth + 1 ||
      script.split('/').some((part, i, parts) => {
        if (i === parts.length - 1 && ['__main__.py', '__init__.py'].includes(part)) return false
        return (
          !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(part) ||
          part.endsWith('.') ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
        )
      })
    )
      throw new Error('Use openswarm run research/SCRIPT.py [ARG...]')
    if (Buffer.byteLength(JSON.stringify(args)) > 32000 || args.some((v) => v.includes('\0')))
      throw new Error('Invalid or oversized research arguments')
    if (!this.guest.runtime) throw new Error('Effective guest resources are unavailable')
    return [
      '/opt/openswarm/bin/python3',
      '-I',
      '-B',
      '/opt/openswarm/runner.py',
      JSON.stringify({
        root: this.guest.root,
        home: this.guest.home,
        runtime: this.guest.runtime,
        script,
        records: this.mission.files,
      }),
      ...args,
    ]
  }
}
