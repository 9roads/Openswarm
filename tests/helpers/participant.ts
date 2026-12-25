import type { TestContext } from '@japa/runner/core'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Git } from '../../cli/git.js'

export const repository = (cleanup: TestContext['cleanup']) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'guides-'))
  cleanup(() => rmSync(root, { recursive: true, force: true }))
  const git = new Git(root)
  git.run(['init', '-q', '--template='])
  mkdirSync(join(git.common, 'info'), { recursive: true })
  const exclude = join(git.common, 'info', 'exclude')
  writeFileSync(exclude, '/scratch/\n')
  return { git, root, exclude, file: join(root, 'AGENTS.md') }
}
