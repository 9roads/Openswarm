#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  Survey,
  answers,
  blind,
  dataset,
  fields,
  practice,
  survey,
  parameters,
} from '../../missions/neptune/survey.ts'
import { audit } from './journal.mjs'
import { digest, readRegular, runnerFiles } from './runner.mjs'
import { followupErrors, replay, snapshots } from './replay.mjs'

const [command, arg, ...rest] = process.argv.slice(2)
const fixture = new URL('../../missions/neptune/', import.meta.url)
const { followup } = JSON.parse(readFileSync(new URL('archive/index.json', fixture)))
const runner = Object.fromEntries(
  runnerFiles.map((name) => [name, digest(readFileSync(new URL(name, import.meta.url)))])
)
const commitmentFor = (salt) => digest(salt + dataset + JSON.stringify(runner))
const write = (dir, filename, data) =>
  writeFileSync(join(dir, filename), JSON.stringify(data) + '\n', { flag: 'wx' })

function initialize(dir) {
  const bundle = join(dir, 'public')
  mkdirSync(dir, { mode: 0o700 })
  mkdirSync(bundle)
  const seed = randomBytes(32).toString('hex')
  writeFileSync(join(dir, 'run.salt'), seed, { mode: 0o600, flag: 'wx' })
  const sha256 = {}
  for (const sky of [practice, survey]) {
    for (const id of sky.tiles) {
      write(bundle, id + '.json', sky.field(id))
      writeFileSync(join(bundle, id + '.fits.gz'), sky.fits(id), { flag: 'wx' })
      sha256[id] = digest(readFileSync(join(bundle, id + '.json')))
    }
  }
  write(bundle, 'followup.json', followup.prompt)
  write(bundle, 'index.json', {
    dataset,
    sha256,
    followupSha256: digest(readFileSync(join(bundle, 'followup.json'))),
    commitment: commitmentFor(seed),
    fields,
    training: practice.tiles,
    answers,
    parameters,
    inventory: survey.inventory(),
    leads: survey.leads,
    runner,
  })
  copyFileSync(new URL('fixtures/README.md', fixture), join(bundle, 'README.md'))
  const guide = readFileSync(new URL('RUN.md', import.meta.url), 'utf8')
  writeFileSync(
    join(bundle, 'RUN.md'),
    guide.replaceAll('../../missions/neptune/fixtures/README.md', 'README.md'),
    { flag: 'wx' }
  )
  for (const name of [...Object.keys(runner), 'SOURCES.md'])
    copyFileSync(new URL(name, import.meta.url), join(bundle, name))
  return { bundle, dataset, commitment: commitmentFor(seed), fields: fields.length }
}

function checkInterpreter() {
  try {
    execFileSync('python3', ['-IB', '-c', 'pass'], {
      env: { PATH: process.env.PATH },
      stdio: 'ignore',
      timeout: 10000,
    })
  } catch {
    throw new Error('Cannot start python3. Activate the project environment before replay.')
  }
}

function run() {
  if (command === 'init' && arg && !rest.length) return initialize(arg)
  if (command === 'demo' && !arg) {
    checkInterpreter()
    const baseline = snapshots([join(import.meta.dirname, 'baseline')])
    const check = (sky) => {
      const result = replay(sky, baseline)
      if (result.partial) throw new Error('The reference method did not complete')
      return result.team
    }
    return { dataset, practice: check(practice), survey: check(survey) }
  }
  if (
    arg &&
    ((['audit', 'blind'].includes(command) && rest.length) ||
      (command === 'followup' && rest.length === 1))
  ) {
    const seed = readFileSync(join(arg, 'run.salt'), 'utf8')
    if (!/^[a-f0-9]{64}$/.test(seed)) throw new Error('Invalid run salt')
    const manifest = JSON.parse(readFileSync(join(arg, 'public', 'index.json')))
    if (manifest.commitment !== commitmentFor(seed) || manifest.dataset !== dataset)
      throw new Error('Run or dataset changed')
    if (command === 'audit') {
      if (rest.length > 32) throw new Error('Use up to 32 trial logs')
      return audit(
        rest.map((path) => readRegular(path, 1024 * 1024).toString()).join('\n'),
        manifest.commitment
      )
    }
    if (command === 'followup') {
      const file = readRegular(rest[0], 16384)
      const errors = followupErrors(followup, JSON.parse(file))
      return { dataset, commitment: manifest.commitment, predictions: digest(file), errors }
    }
    checkInterpreter()
    const projects = snapshots(rest)
    const control = replay(new Survey(/^control-/), projects)
    return {
      dataset,
      commitment: manifest.commitment,
      ...replay(blind, projects),
      control,
    }
  }
  throw new Error(
    'Use demo | init NEW_DIR | audit DIR LOG.jsonl ... | blind DIR PROJECT ... | followup DIR PREDICTIONS.json'
  )
}

try {
  console.log(JSON.stringify(run(), null, 2))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
