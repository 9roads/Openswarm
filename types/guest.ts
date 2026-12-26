import type { ExecHandle } from 'microsandbox'

export type GuestOptions = {
  cwd?: string
  env?: Record<string, string>
  timeoutMs?: number
  input?: string | Uint8Array
  max?: number
  pipe?: boolean
}

export interface Guest {
  readonly root: string
  readonly home: string
  readonly repo: string
  readonly runtime?: { image: string; cpus: number; memoryMiB: number; diskGiB: number }
  readonly timeoutMs: number
  checkDisk(bytes: number): void
  run(argv: string[], options?: GuestOptions): Promise<Buffer>
  stream(argv: string[], options?: GuestOptions): Promise<ExecHandle>
}
