import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

export default class Runtime {
  static doctor(home: string, env: Record<string, string> = {}) {
    const args = [
      '--import',
      import.meta.resolve('@poppinss/ts-exec'),
      join(import.meta.dirname, '../../cli/openswarm.ts'),
      'doctor',
      '--json',
    ]
    return spawnSync(process.execPath, args, {
      cwd: home,
      encoding: 'utf8',
      timeout: 10000,
      env: { PATH: process.env.PATH, HOME: home, ...env },
    })
  }
}
