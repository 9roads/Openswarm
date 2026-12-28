import { spawnSync } from 'node:child_process'
import { participantBinary } from './participant_cli.js'

export default class Runtime {
  static doctor(home: string, env: Record<string, string> = {}) {
    return spawnSync(participantBinary(), ['doctor', '--json'], {
      cwd: home,
      encoding: 'utf8',
      timeout: 10000,
      env: { PATH: process.env.PATH, HOME: home, ...env },
    })
  }
}
