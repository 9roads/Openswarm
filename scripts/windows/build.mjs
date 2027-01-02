import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { ParticipantRelease } from '../../cli/release.js'
import { platforms, windowsCandidate } from '../../cli/distribution.js'

new ParticipantRelease(process.cwd()).buildWindows()
copyFileSync('scripts/windows/install.ps1', 'tmp/windows/install.ps1')
copyFileSync('docs/windows.md', 'tmp/windows/README.md')

// Keep these test binaries out of the participant package. They include
// simulated SDK backends and a separate, opt-in runtime check.
if (process.argv.includes('--tests')) {
  mkdirSync('tmp/windows-tests', { recursive: true })
  for (const target of windowsCandidate.targets) {
    const [GOOS, GOARCH, triple] = platforms[target]
    const env = { ...process.env, GOOS, GOARCH, CC: 'zig cc -target ' + triple }
    execFileSync('sh', ['cli/go.sh', 'vet', '-mod=readonly', './...'], { env, stdio: 'inherit' })
    execFileSync(
      'sh',
      [
        'cli/go.sh',
        'test',
        '-c',
        '-mod=readonly',
        '-trimpath',
        '-buildvcs=false',
        '-tags=netgo,osusergo',
        '-ldflags=-s -w -buildid= -linkmode=external -extldflags=-s',
        '-o',
        '../tmp/windows-tests/' + target + '.test.exe',
        '.',
      ],
      { env, stdio: 'inherit' }
    )
  }
}
